// Pruebas de extremo a extremo contra los emuladores: login, reglas por rol, privilegios por usuario y webhook de camara.
// Uso: levantar emuladores, correr seed-emulator.mjs y luego este archivo.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithCustomToken, signInAnonymously } from 'firebase/auth';
import {
    getFirestore, connectFirestoreEmulator, collection, collectionGroup, doc, getDoc, getDocs,
    setDoc, updateDoc, deleteDoc, deleteField, writeBatch, query, where, orderBy, serverTimestamp
} from 'firebase/firestore';
import { getFunctions, connectFunctionsEmulator, httpsCallable } from 'firebase/functions';
import { PROJECT_ID, EMULATOR, localDate, isoDaysAgo, sha256 } from './lib.mjs';
import { createPhone } from './telefono-falso.mjs';

const seed = JSON.parse(fs.readFileSync(new URL('./dev-seed.json', import.meta.url), 'utf8'));
// Catalogo de privilegios (el mismo archivo que cargan las paginas)
const PRIV = createRequire(import.meta.url)('../privilegios.js');
const WEBHOOK = `http://${EMULATOR.functions[0]}:${EMULATOR.functions[1]}/${PROJECT_ID}/us-central1/anprWebhook`;
const A = 'condo-villa-ferrer';
const B = 'condo-los-olivos';
const C = 'condo-inactivo';

let passed = 0;
const failures = [];
let appCounter = 0;

function client() {
    const app = initializeApp({ projectId: PROJECT_ID, apiKey: 'fake-api-key' }, `app-${++appCounter}`);
    const auth = getAuth(app);
    connectAuthEmulator(auth, `http://${EMULATOR.auth}`, { disableWarnings: true });
    const db = getFirestore(app);
    const [fsHost, fsPort] = EMULATOR.firestore.split(':');
    connectFirestoreEmulator(db, fsHost, Number(fsPort));
    const functions = getFunctions(app, 'us-central1');
    connectFunctionsEmulator(functions, ...EMULATOR.functions);
    return { app, auth, db, functions };
}

async function loginAs(code) {
    const c = client();
    const result = await httpsCallable(c.functions, 'login')({ code });
    c.login = result.data;
    if (result.data.success) await signInWithCustomToken(c.auth, result.data.token);
    return c;
}

function record(name, ok, detail = '') {
    if (ok) { passed++; console.log(`  ok   ${name}`); }
    else { failures.push(name); console.log(`  FALLA ${name} ${detail}`); }
}

async function allowed(name, fn) {
    try { await fn(); record(name, true); }
    catch (e) { record(name, false, `-> se esperaba permitido: ${e.code || e.message}`); }
}

async function denied(name, fn) {
    try { await fn(); record(name, false, '-> se esperaba denegado y fue permitido'); }
    catch (e) {
        const code = String(e.code || '');
        record(name, code.includes('permission-denied') || code.includes('unauthenticated'), `-> error inesperado: ${code || e.message}`);
    }
}

// Espera hasta que fn() devuelva algo verdadero (los disparadores de Firestore son asincronos)
async function waitFor(name, fn, timeoutMs = 20000) {
    const until = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < until) {
        try { last = await fn(); if (last) { record(name, true); return last; } } catch (e) { last = e.code || e.message; }
        await new Promise((r) => setTimeout(r, 400));
    }
    record(name, false, `-> no se cumplio en ${timeoutMs / 1000}s (${JSON.stringify(last)})`);
    return null;
}

// Periodo de cuota 'YYYY-MM' de hace n meses, en hora de Guatemala
function periodMonthsAgo(n) {
    const [y, m] = localDate(0).split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 - n, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function equal(name, actual, expected) {
    record(name, JSON.stringify(actual) === JSON.stringify(expected), `-> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`);
}

async function camera(params, body, headers = { 'Content-Type': 'application/json' }) {
    const qs = new URLSearchParams(params).toString();
    const res = await fetch(`${WEBHOOK}${qs ? '?' + qs : ''}`, {
        method: 'POST', headers, body: typeof body === 'string' || body instanceof FormData ? body : JSON.stringify(body)
    });
    return { status: res.status, body: await res.json() };
}

async function run() {
    // ───────── Login ─────────
    console.log('\nLogin');
    const nobody = client();
    const bad = await httpsCallable(nobody.functions, 'login')({ code: 'ZZ000' });
    equal('codigo inexistente es rechazado', bad.data.success, false);

    const inactive = await httpsCallable(nobody.functions, 'login')({ code: 'CC300' });
    equal('condominio sin servicio no entra', inactive.data.error, 'El condominio no está activo');

    const master = await loginAs(seed.masterCode);
    equal('master entra', [master.login.success, master.login.role, master.login.redirect], [true, 'master', 'master.html']);
    const admin = await loginAs('VF100');
    equal('admin entra', [admin.login.role, admin.login.redirect, admin.login.session.condominioName], ['admin', 'admin.html', 'Villa Ferrer']);
    const guard = await loginAs('vp103');
    equal('guardia entra (minusculas)', [guard.login.role, guard.login.redirect], ['policia', 'garita.html']);
    const ana = await loginAs('VA101');
    equal('vecino entra', [ana.login.role, ana.login.session.userCasa], ['vecino', 'Casa 12']);
    equal('el login no devuelve datos de otros', Object.keys(ana.login.user).sort(), ['casa', 'condominioId', 'id', 'name', 'role']);
    const auditor = await loginAs('VS104');
    equal('auditor entra a su panel', [auditor.login.role, auditor.login.redirect], ['auditor', 'auditor.html']);

    // ───────── Sin sesion / anonimo ─────────
    console.log('\nSin sesion');
    await denied('sin sesion no lee condominios', () => getDocs(collection(nobody.db, 'condominios')));
    await denied('sin sesion no lee codigos', () => getDocs(collection(nobody.db, 'codigos')));
    await denied('sin sesion no lee datos privados', () => getDoc(doc(nobody.db, '_privado/auth')));
    const anon = client();
    await signInAnonymously(anon.auth);
    await denied('anonimo no lee condominios', () => getDoc(doc(anon.db, `condominios/${A}`)));
    await denied('anonimo no lee mensajes globales', () => getDocs(collection(anon.db, 'mensajes_globales')));
    await denied('anonimo no lee usuarios', () => getDocs(collection(anon.db, `condominios/${A}/usuarios`)));

    // ───────── Master ─────────
    console.log('\nMaster');
    await allowed('master lista condominios', async () => {
        const snap = await getDocs(collection(master.db, 'condominios'));
        if (snap.size !== 3) throw new Error(`esperaba 3, hay ${snap.size}`);
    });
    await allowed('master lista todos los usuarios', async () => {
        const snap = await getDocs(collectionGroup(master.db, 'usuarios'));
        if (snap.size !== 10) throw new Error(`esperaba 10, hay ${snap.size}`);
    });
    await allowed('master lee codigos', () => getDocs(collection(master.db, 'codigos')));
    await allowed('master cambia ajustes de condominio', () => updateDoc(doc(master.db, `condominios/${B}`), { hasLPR: true }));
    await denied('master no lee datos privados', () => getDoc(doc(master.db, '_privado/auth')));

    // ───────── Admin ─────────
    console.log('\nAdmin de Villa Ferrer');
    await allowed('admin lee usuarios propios', () => getDocs(collection(admin.db, `condominios/${A}/usuarios`)));
    await allowed('admin lee codigos propios', () => getDocs(query(collection(admin.db, 'codigos'), where('condominioId', '==', A))));
    await denied('admin no lee usuarios de otro condominio', () => getDocs(collection(admin.db, `condominios/${B}/usuarios`)));
    await denied('admin no lee codigos de otro condominio', () => getDocs(query(collection(admin.db, 'codigos'), where('condominioId', '==', B))));
    await denied('admin no lee todos los codigos', () => getDocs(collection(admin.db, 'codigos')));
    await denied('admin no lista condominios', () => getDocs(collection(admin.db, 'condominios')));
    await denied('admin no edita su condominio', () => updateDoc(doc(admin.db, `condominios/${A}`), { active: true }));
    await denied('admin no usa consultas globales', () => getDocs(collectionGroup(admin.db, 'usuarios')));

    const newUser = { id: 'u-nuevo', condominioId: A, name: 'Nuevo Vecino', role: 'vecino', casa: 'Casa 1', phone: '1', email: '', paymentStatus: 'al_dia', morosoSince: null, active: true, createdAt: new Date().toISOString() };
    await allowed('admin crea usuario con codigo', () => {
        const batch = writeBatch(admin.db);
        batch.set(doc(admin.db, 'codigos/VN555'), { condominioId: A, userId: 'u-nuevo', role: 'vecino', createdAt: newUser.createdAt });
        batch.set(doc(admin.db, `condominios/${A}/usuarios/u-nuevo`), newUser);
        return batch.commit();
    });
    await allowed('admin crea un auditor', () => {
        const batch = writeBatch(admin.db);
        batch.set(doc(admin.db, 'codigos/VA556'), { condominioId: A, userId: 'u-auditor2', role: 'auditor', createdAt: newUser.createdAt });
        batch.set(doc(admin.db, `condominios/${A}/usuarios/u-auditor2`), { ...newUser, id: 'u-auditor2', name: 'Auditor Nuevo', role: 'auditor', casa: '', paymentStatus: null });
        return batch.commit();
    });
    await denied('codigo ocupado rechaza la escritura', () => setDoc(doc(admin.db, 'codigos/VA101'), { condominioId: A, userId: 'u-nuevo', role: 'vecino', createdAt: newUser.createdAt }));
    await denied('admin no crea codigo para otro condominio', () => setDoc(doc(admin.db, 'codigos/XX999'), { condominioId: B, userId: 'u-x', role: 'vecino', createdAt: newUser.createdAt }));
    await denied('admin no crea usuario master', () => setDoc(doc(admin.db, `condominios/${A}/usuarios/u-malo`), { ...newUser, id: 'u-malo', role: 'master' }));
    await denied('admin no guarda el codigo dentro del usuario', () => setDoc(doc(admin.db, `condominios/${A}/usuarios/u-malo`), { ...newUser, id: 'u-malo', accessCode: 'AA111' }));
    await denied('admin no crea usuario en otro condominio', () => setDoc(doc(admin.db, `condominios/${B}/usuarios/u-malo`), { ...newUser, id: 'u-malo', condominioId: B }));
    await allowed('admin marca moroso', () => updateDoc(doc(admin.db, `condominios/${A}/usuarios/u-nuevo`), { paymentStatus: 'moroso', morosoSince: new Date().toISOString() }));
    await allowed('admin envia mensaje', () => setDoc(doc(admin.db, `condominios/${A}/mensajes/msg-test`), { id: 'msg-test', condominioId: A, fromName: 'Admin', toRole: 'all', subject: 'Hola', body: 'Prueba', read: false, createdAt: new Date().toISOString() }));
    await denied('admin no borra mensajes globales', () => deleteDoc(doc(admin.db, 'mensajes_globales/msg-global')));
    const nuevo = await loginAs('VN555');
    equal('el usuario nuevo puede entrar con su codigo', [nuevo.login.success, nuevo.login.role], [true, 'vecino']);

    // ───────── Guardia ─────────
    console.log('\nGuardia de Villa Ferrer');
    await allowed('guardia lee vecinos', () => getDocs(collection(guard.db, `condominios/${A}/usuarios`)));
    await allowed('guardia lee vehiculos', () => getDocs(collection(guard.db, `condominios/${A}/vehiculos`)));
    await allowed('guardia lee visitas de hoy', () => getDocs(query(collection(guard.db, `condominios/${A}/visitas`), where('visitDate', '==', localDate(0)))));
    await denied('guardia no lee codigos', () => getDocs(query(collection(guard.db, 'codigos'), where('condominioId', '==', A))));
    await denied('guardia no lee un codigo puntual', () => getDoc(doc(guard.db, 'codigos/VF100')));
    await denied('guardia no crea usuarios', () => setDoc(doc(guard.db, `condominios/${A}/usuarios/u-malo`), { ...newUser, id: 'u-malo' }));
    await denied('guardia no edita usuarios', () => updateDoc(doc(guard.db, `condominios/${A}/usuarios/u-ana`), { paymentStatus: 'al_dia' }));
    await denied('guardia no lee otro condominio', () => getDocs(collection(guard.db, `condominios/${B}/vehiculos`)));
    await allowed('guardia registra ingreso de visita', () => updateDoc(doc(guard.db, `condominios/${A}/visitas/vis-maria`), { status: 'entered', enteredAt: new Date().toISOString() }));
    await denied('guardia no cambia otros datos de la visita', () => updateDoc(doc(guard.db, `condominios/${A}/visitas/vis-maria`), { visitorName: 'Otro' }));
    await allowed('guardia registra en historial', () => setDoc(doc(guard.db, `condominios/${A}/camera_logs/log-manual`), { id: 'log-manual', condominioId: A, plate: 'RESIDENTE', status: 'Authorized', reason: 'Acceso QR', createdAt: new Date().toISOString() }));
    await denied('guardia no altera el historial', () => updateDoc(doc(guard.db, `condominios/${A}/camera_logs/log-manual`), { status: 'Denied' }));
    await allowed('guardia lee mensajes para guardias', () => getDocs(query(collection(guard.db, `condominios/${A}/mensajes`), where('toRole', 'in', ['all', 'policia']))));
    await denied('guardia no lee mensajes de vecinos', () => getDocs(collection(guard.db, `condominios/${A}/mensajes`)));

    const verify = httpsCallable(guard.functions, 'verifyAccessCode');
    equal('garita valida codigo de vecino', (await verify({ code: 'va101' })).data.user?.name, 'Ana García');
    equal('garita ve estado moroso', (await verify({ code: 'VM102' })).data.user?.paymentStatus, 'moroso');
    equal('garita no valida codigos de otro condominio', (await verify({ code: 'LJ201' })).data.user, null);
    equal('garita no valida codigos inexistentes', (await verify({ code: 'QQ123' })).data.user, null);

    // ───────── Vecino ─────────
    console.log('\nVecino (Ana)');
    await allowed('vecino lee su ficha', () => getDoc(doc(ana.db, `condominios/${A}/usuarios/u-ana`)));
    await denied('vecino no lee la ficha de otro', () => getDoc(doc(ana.db, `condominios/${A}/usuarios/u-maria`)));
    await denied('vecino no lista vecinos', () => getDocs(collection(ana.db, `condominios/${A}/usuarios`)));
    await allowed('vecino lee sus visitas', async () => {
        const snap = await getDocs(query(collection(ana.db, `condominios/${A}/visitas`), where('userId', '==', 'u-ana')));
        if (snap.size !== 3) throw new Error(`esperaba 3, hay ${snap.size}`);
    });
    await denied('vecino no lee visitas de otros', () => getDocs(collection(ana.db, `condominios/${A}/visitas`)));
    await denied('vecino no lee visitas ajenas por usuario', () => getDocs(query(collection(ana.db, `condominios/${A}/visitas`), where('userId', '==', 'u-maria'))));
    const visit = { id: 'vis-nueva', condominioId: A, userId: 'u-ana', visitorName: 'Amigo', visitorInfo: '', vehiclePlate: 'P-777NEW', plateNorm: 'P777NEW', visitDate: localDate(0), visitTime: null, casa: 'Casa 12', qrCode: 'VISNEW1', status: 'pending', visitType: null, endDate: null, enteredAt: null, createdAt: new Date().toISOString() };
    await allowed('vecino crea su visita', () => setDoc(doc(ana.db, `condominios/${A}/visitas/vis-nueva`), visit));
    await allowed('vecino la convierte en temporal', () => updateDoc(doc(ana.db, `condominios/${A}/visitas/vis-nueva`), { visitType: 'temporal', endDate: localDate(7) }));
    await denied('vecino no crea visitas a nombre de otro', () => setDoc(doc(ana.db, `condominios/${A}/visitas/vis-mala`), { ...visit, id: 'vis-mala', userId: 'u-maria' }));
    await denied('vecino no se adueña de visitas ajenas', () => updateDoc(doc(ana.db, `condominios/${A}/visitas/vis-maria`), { userId: 'u-ana' }));
    await allowed('vecino registra su vehiculo', () => setDoc(doc(ana.db, `condominios/${A}/vehiculos/veh-nuevo`), { id: 'veh-nuevo', condominioId: A, userId: 'u-ana', plate: 'P-888NEW', plateNorm: 'P888NEW', brand: '', model: '', color: '', marbeteCode: 'MARNEW1', createdAt: new Date().toISOString() }));
    await allowed('vecino elimina su vehiculo', () => deleteDoc(doc(ana.db, `condominios/${A}/vehiculos/veh-nuevo`)));
    await denied('vecino no elimina vehiculos ajenos', () => deleteDoc(doc(ana.db, `condominios/${A}/vehiculos/veh-maria-1`)));
    await denied('vecino no lee vehiculos ajenos', () => getDocs(collection(ana.db, `condominios/${A}/vehiculos`)));
    await allowed('vecino lee sus mensajes', async () => {
        const snap = await getDocs(query(collection(ana.db, `condominios/${A}/mensajes`), where('toRole', 'in', ['all', 'vecino'])));
        if (snap.size !== 2) throw new Error(`esperaba 2, hay ${snap.size}`);
    });
    await denied('vecino no lee mensajes de guardias', () => getDoc(doc(ana.db, `condominios/${A}/mensajes/msg-guardias`)));
    await allowed('vecino lee mensajes globales', () => getDocs(collection(ana.db, 'mensajes_globales')));
    await allowed('vecino marca mensaje global leido', () => updateDoc(doc(ana.db, 'mensajes_globales/msg-global'), { read: true }));
    await allowed('vecino marca mensaje leido', () => updateDoc(doc(ana.db, `condominios/${A}/mensajes/msg-vecinos`), { read: true }));
    await denied('vecino no edita el texto del mensaje', () => updateDoc(doc(ana.db, `condominios/${A}/mensajes/msg-vecinos`), { body: 'hackeado' }));
    await denied('vecino no se cambia el estado de pago', () => updateDoc(doc(ana.db, `condominios/${A}/usuarios/u-ana`), { paymentStatus: 'al_dia' }));
    await denied('vecino no escribe historial', () => setDoc(doc(ana.db, `condominios/${A}/camera_logs/log-malo`), { id: 'log-malo', condominioId: A, plate: 'X', status: 'Authorized', reason: '', createdAt: new Date().toISOString() }));
    await denied('vecino no usa la verificacion de garita', () => httpsCallable(ana.functions, 'verifyAccessCode')({ code: 'VF100' }));

    // ───────── Confirmar la propia clave (aplicar la cuota del mes en cobro manual) ─────────
    console.log('\nConfirmar la propia clave');
    const confirmOwn = (user, code) => httpsCallable(user.functions, 'confirmOwnCode')({ code });
    equal('confirmar: la clave propia vale (sin importar mayusculas)', (await confirmOwn(admin, 'vf100')).data.ok, true);
    equal('confirmar: el codigo de otra persona NO vale y no dice de quien es', (await confirmOwn(admin, 'VA101')).data, { ok: false });
    equal('confirmar: una clave inventada o vacia tampoco', [(await confirmOwn(admin, 'ZZZ999')).data.ok, (await confirmOwn(admin, '')).data.ok, (await confirmOwn(admin, '   ')).data.ok], [false, false, false]);
    equal('confirmar: el guardia confirma su propio codigo y no el del administrador', [(await confirmOwn(guard, 'vp103')).data.ok, (await confirmOwn(guard, 'VF100')).data.ok], [true, false]);
    equal('confirmar: el master confirma su clave y no una de condominio', [(await confirmOwn(master, seed.masterCode)).data.ok, (await confirmOwn(master, 'VF100')).data.ok], [true, false]);
    // Pocos intentos fallidos: a los 5 se bloquea (aunque despues se escriba la clave correcta) y no afecta a los demas usuarios
    for (let i = 0; i < 5; i++) await confirmOwn(ana, 'MALA' + i);
    const blockedAfter = await confirmOwn(ana, 'VA101').then(() => 'permitido', (e) => String(e.code || e.message));
    equal('confirmar: tras 5 fallos se bloquea unos minutos, aunque despues se escriba la clave correcta', blockedAfter.includes('resource-exhausted'), true);
    equal('confirmar: el bloqueo es de ese usuario, el resto sigue confirmando', (await confirmOwn(admin, 'VF100')).data.ok, true);

    // ───────── Camara LPR ─────────
    console.log('\nCamara LPR');
    const itms = (plate) => ({ Picture: { Plate: { PlateNumber: plate }, SnapInfo: { DeviceID: 'CAM-01' } } });

    let r = await camera({ condominioId: A }, itms('P987XYZ'));
    equal('vecino al dia abre', [r.body.Command, r.body.Plate], ['Open', 'P987XYZ']);
    r = await camera({ condominioId: A }, itms('P987XYZ'));
    equal('aviso repetido se ignora', r.body.Message, 'Duplicate skipped');
    r = await camera({ condominioId: A }, itms('P-111-MOR'));
    equal('moroso en periodo de gracia abre', r.body.Command, 'Open');
    r = await camera({ condominioId: A }, itms('P123ABC'));
    equal('visita programada abre', [r.body.Command, r.body.Reason], ['Open', 'Visita programada: Roberto Herrera']);
    r = await camera({ condominioId: A }, itms('M456DEF'));
    equal('vecino temporal vigente abre', r.body.Command, 'Open');
    r = await camera({ condominioId: A }, itms('P999OLD'));
    equal('visita pendiente muy vieja no abre', r.body.Command, 'Close');
    r = await camera({ condominioId: A }, itms('P000ZZZ'));
    equal('placa desconocida no abre', [r.body.Command, r.body.Reason], ['Close', 'Placa no registrada']);
    r = await camera({ condominioId: B }, itms('P555AAA'));
    equal('moroso sin periodo de gracia no abre', r.body.Command, 'Close');
    r = await camera({ condominioId: B }, itms('P222BBB'));
    equal('placa de otro condominio no abre', r.body.Command, 'Close');
    r = await camera({ id: A }, { PlateNumber: 'p-222-bbb' });
    equal('acepta ?id= y formato simple', [r.body.Command, r.body.Plate], ['Open', 'P222BBB']);
    r = await camera({}, { Picture: { Plate: { PlateNumber: 'P777NEW' }, SnapInfo: { DeviceID: A } } });
    equal('toma el condominio del DeviceID', r.body.Command, 'Open');

    const form = new FormData();
    form.append('info', JSON.stringify({ Events: [] }));
    form.append('file', new Blob([new Uint8Array(2048)], { type: 'image/jpeg' }), 'P333MAR-20260929114824-plate.jpg');
    r = await camera({ condominioId: A }, form, {});
    equal('lee la placa del nombre de la foto', r.body.Plate, 'P333MAR');

    r = await camera({ condominioId: A }, '<Event><PlateNumber>P-000-XML</PlateNumber></Event>', { 'Content-Type': 'text/xml' });
    equal('lee la placa en XML', r.body.Plate, 'P000XML');
    r = await camera({ condominioId: A }, { Heartbeat: true });
    equal('latido sin placa responde sin abrir', [r.status, r.body.Plate], [200, 'NOPLATE']);
    r = await camera({}, { PlateNumber: 'P444SIN' });
    equal('sin condominio se registra aparte', r.body.error, 'condominioId is required, but event was logged');
    r = await camera({ condominioId: 'no-existe' }, itms('P987XYZ'));
    equal('condominio inexistente no abre', r.body.Command, 'Close');

    const logs = await getDocs(collection(admin.db, `condominios/${A}/camera_logs`));
    const byPlate = Object.fromEntries(logs.docs.map((d) => [d.data().plate, d.data().status]));
    equal('historial guarda los estados', [byPlate.P987XYZ, byPlate.P111MOR, byPlate.P123ABC, byPlate.P000ZZZ, byPlate.NOPLATE],
        ['Authorized', 'Reminder', 'Authorized', 'Denied', undefined]);
    const visitSnap = await getDoc(doc(admin.db, `condominios/${A}/visitas/vis-hoy`));
    equal('la visita queda marcada como ingresada', visitSnap.data().status, 'entered');
    const orphans = await getDocs(collection(master.db, 'camera_logs_huerfanos'));
    equal('lecturas sin condominio quedan para el master', orphans.size, 2);

    // Registro de ingresos y salidas (accesos.js): cada lectura de la camara que no es un aviso repetido queda como una ENTRADA con sus campos propios
    {
        const accSnap = await getDocs(collection(admin.db, `condominios/${A}/accesos`));
        const camera = accSnap.docs.map((d) => d.data()).filter((x) => x.source === 'camara');
        const by = (plate) => camera.filter((x) => x.plate === plate);
        equal('camara: una lectura por cada registro del historial de la camara (el aviso repetido no suma)', camera.length, logs.docs.filter((d) => d.data().rawPayload !== undefined).length);
        const one = (plate) => { const x = by(plate)[0] || {}; return { direction: x.direction, kind: x.kind, via: x.via, outcome: x.outcome, userId: x.userId, casa: x.casa, moroso: x.moroso, guardId: x.guardId, source: x.source }; };
        equal('camara: el vecino al dia entra como vehiculo suyo, con su casa y sin guardia', [by('P987XYZ').length, one('P987XYZ'), by('P987XYZ')[0].vehicleId, by('P987XYZ')[0].day.length, by('P987XYZ')[0].at.length],
            [1, { direction: 'entrada', kind: 'vehiculo', via: 'camara', outcome: 'autorizado', userId: 'u-ana', casa: 'Casa 12', moroso: false, guardId: undefined, source: 'camara' }, 'veh-ana-1', 10, 24]);
        equal('camara: el moroso con gracia entra con aviso de mora', one('P111MOR'), { direction: 'entrada', kind: 'vehiculo', via: 'camara', outcome: 'aviso_mora', userId: 'u-maria', casa: 'Casa 23', moroso: true, guardId: undefined, source: 'camara' });
        equal('camara: la visita programada es una visita, con su visitante y el vecino que la autoriza',
            [one('P123ABC').kind, by('P123ABC')[0].visitId, by('P123ABC')[0].visitorName, one('P123ABC').userId, by('P123ABC')[0].name, one('P123ABC').outcome], ['visita', 'vis-hoy', 'Roberto Herrera', 'u-ana', 'Ana García', 'autorizado']);
        equal('camara: el vecino temporal es una visita de tipo temporal (no un vecino)', [one('M456DEF').kind, by('M456DEF')[0].visitType, by('M456DEF')[0].visitId], ['visita', 'temporal', 'vis-temporal']);
        equal('camara: una placa desconocida queda como denegada y sin vecino', [one('P000ZZZ').outcome, one('P000ZZZ').userId, by('P000ZZZ')[0].reason], ['denegado', undefined, 'Placa no registrada']);
        equal('camara: una visita pendiente muy vieja ya no vale: queda denegada como placa desconocida', [one('P999OLD').outcome, by('P999OLD')[0].reason], ['denegado', 'Placa no registrada']);
    }

    // ───────── Auditor: lee todo su condominio, no escribe nada ─────────
    // Clave secreta de la camara: mientras el condominio no la tenga, entra como antes; con clave, solo con ella
    {
        const privado = `http://${EMULATOR.firestore}/v1/projects/${PROJECT_ID}/databases/(default)/documents/_privado/camaras/claves/${A}`;
        const owner = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };
        await setDoc(doc(admin.db, `condominios/${A}/vehiculos/veh-key`), { id: 'veh-key', condominioId: A, userId: 'u-maria', plate: 'P-KEY001', plateNorm: 'PKEY001', brand: '', model: '', color: '', marbeteCode: 'MARKEY1', createdAt: new Date().toISOString() });
        const put = await fetch(privado, { method: 'PATCH', headers: owner, body: JSON.stringify({ fields: { condominioId: { stringValue: A }, keyHash: { stringValue: sha256('ClaveDePrueba-2026-XYZ') }, updatedAt: { stringValue: new Date().toISOString() } } }) });
        equal('la clave de la camara se guarda en _privado (solo el servidor la lee)', put.status, 200);
        r = await camera({ condominioId: A }, itms('PKEY001'));
        equal('con clave configurada, la camara sin clave no entra', [r.body.Command, /clave/i.test(r.body.Reason || '')], ['Close', true]);
        r = await camera({ condominioId: A, key: 'otra-clave-equivocada' }, itms('PKEY001'));
        equal('con la clave equivocada tampoco', r.body.Command, 'Close');
        await denied('ni un administrador lee la clave de la camara', () => getDoc(doc(admin.db, `_privado/camaras/claves/${A}`)));
        r = await camera({ condominioId: A, key: 'ClaveDePrueba-2026-XYZ' }, itms('PKEY001'));
        equal('con la clave correcta abre al vecino', [r.body.Command, /María|Vecino permanente/.test(r.body.Reason || '')], ['Open', true]);
        await fetch(privado, { method: 'DELETE', headers: owner });
        r = await camera({ condominioId: A }, itms('PKEY001'));
        equal('sin clave configurada (la misma placa en menos de 30 s se ignora), la camara sigue como antes', r.body.Command, 'OK');
    }

    console.log('\nAuditor de Villa Ferrer');
    const tomorrowIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await allowed('auditor lee su condominio', () => getDoc(doc(auditor.db, `condominios/${A}`)));
    await allowed('auditor lee todos los usuarios', async () => {
        const snap = await getDocs(collection(auditor.db, `condominios/${A}/usuarios`));
        if (snap.size < 5) throw new Error(`esperaba 5 o mas, hay ${snap.size}`);
    });
    await allowed('auditor lee todas las visitas', () => getDocs(collection(auditor.db, `condominios/${A}/visitas`)));
    await allowed('auditor lee visitas por rango de fechas', () => getDocs(query(collection(auditor.db, `condominios/${A}/visitas`),
        where('visitDate', '>=', localDate(-30)), where('visitDate', '<=', localDate(0)))));
    await allowed('auditor lee todos los vehiculos', () => getDocs(collection(auditor.db, `condominios/${A}/vehiculos`)));
    await allowed('auditor lee el historial de accesos por rango', async () => {
        const snap = await getDocs(query(collection(auditor.db, `condominios/${A}/camera_logs`),
            where('createdAt', '>=', isoDaysAgo(1)), where('createdAt', '<', tomorrowIso), orderBy('createdAt', 'desc')));
        if (snap.size === 0) throw new Error('el historial vino vacio');
    });
    await allowed('auditor lee todos los mensajes del condominio', async () => {
        const snap = await getDocs(collection(auditor.db, `condominios/${A}/mensajes`));
        if (snap.size < 3) throw new Error(`esperaba 3 o mas, hay ${snap.size}`);
    });
    await allowed('auditor lee mensajes globales', () => getDocs(collection(auditor.db, 'mensajes_globales')));
    await denied('auditor no lee codigos de acceso', () => getDocs(query(collection(auditor.db, 'codigos'), where('condominioId', '==', A))));
    await denied('auditor no lee un codigo puntual', () => getDoc(doc(auditor.db, 'codigos/VF100')));
    await denied('auditor no lee otro condominio', () => getDocs(collection(auditor.db, `condominios/${B}/usuarios`)));
    await denied('auditor no usa consultas globales', () => getDocs(collectionGroup(auditor.db, 'usuarios')));
    await denied('auditor no crea usuarios', () => setDoc(doc(auditor.db, `condominios/${A}/usuarios/u-malo`), { ...newUser, id: 'u-malo' }));
    await denied('auditor no edita usuarios', () => updateDoc(doc(auditor.db, `condominios/${A}/usuarios/u-maria`), { paymentStatus: 'al_dia' }));
    await denied('auditor no se edita a si mismo', () => updateDoc(doc(auditor.db, `condominios/${A}/usuarios/u-sofia`), { role: 'admin' }));
    await denied('auditor no elimina usuarios', () => deleteDoc(doc(auditor.db, `condominios/${A}/usuarios/u-maria`)));
    await denied('auditor no crea codigos', () => setDoc(doc(auditor.db, 'codigos/VZ999'), { condominioId: A, userId: 'u-sofia', role: 'admin', createdAt: new Date().toISOString() }));
    await denied('auditor no crea visitas', () => setDoc(doc(auditor.db, `condominios/${A}/visitas/vis-aud`), { ...visit, id: 'vis-aud', userId: 'u-sofia' }));
    await denied('auditor no marca ingresos', () => updateDoc(doc(auditor.db, `condominios/${A}/visitas/vis-vieja`), { status: 'entered', enteredAt: new Date().toISOString() }));
    await denied('auditor no elimina visitas', () => deleteDoc(doc(auditor.db, `condominios/${A}/visitas/vis-vieja`)));
    await denied('auditor no registra vehiculos', () => setDoc(doc(auditor.db, `condominios/${A}/vehiculos/veh-aud`), { id: 'veh-aud', condominioId: A, userId: 'u-sofia', plate: 'P-000AUD', plateNorm: 'P000AUD', brand: '', model: '', color: '', marbeteCode: 'MARAUD1', createdAt: new Date().toISOString() }));
    await denied('auditor no elimina vehiculos', () => deleteDoc(doc(auditor.db, `condominios/${A}/vehiculos/veh-ana-1`)));
    await denied('auditor no escribe historial', () => setDoc(doc(auditor.db, `condominios/${A}/camera_logs/log-aud`), { id: 'log-aud', condominioId: A, plate: 'X', status: 'Authorized', reason: '', createdAt: new Date().toISOString() }));
    await denied('auditor no borra historial', () => deleteDoc(doc(auditor.db, `condominios/${A}/camera_logs/log-manual`)));
    await denied('auditor no envia mensajes', () => setDoc(doc(auditor.db, `condominios/${A}/mensajes/msg-aud`), { id: 'msg-aud', condominioId: A, fromName: 'Auditor', toRole: 'all', subject: 'x', body: 'x', read: false, createdAt: new Date().toISOString() }));
    await denied('auditor no marca mensajes como leidos', () => updateDoc(doc(auditor.db, `condominios/${A}/mensajes/msg-test`), { read: true }));
    await denied('auditor no marca mensajes globales', () => updateDoc(doc(auditor.db, 'mensajes_globales/msg-global'), { read: false }));
    await denied('auditor no edita su condominio', () => updateDoc(doc(auditor.db, `condominios/${A}`), { hasLPR: false }));
    await denied('auditor no usa la verificacion de garita', () => httpsCallable(auditor.functions, 'verifyAccessCode')({ code: 'VF100' }));
    await denied('auditor no elimina condominios', () => httpsCallable(auditor.functions, 'deleteCondominio')({ condominioId: B }));

    // ───────── Sistema Financiero (OIKOS) ─────────
    console.log('\nSistema Financiero');
    // Una sola base de vecinos: finanzas_residentes guarda solo los datos financieros del vecino (mismo id)
    const finRes = { id: 'u-ana', dpi: '1234567890101', lot: '', notes: 'Paga por transferencia', feeFrom: '2026-11', updated_at: new Date().toISOString() };
    const finTx = { id: 'fee_u-ana_2026-11', date: new Date().toISOString(), type: 'charge', kind: 'fee', period: '2026-11', amount: 500, concept: 'Cuota - Noviembre 2026', resiId: 'u-ana', auto: true, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
    const finRef = (col, id) => (c) => doc(c.db, `condominios/${A}/${col}/${id}`);
    await allowed('admin guarda los datos financieros de un vecino', () => setDoc(finRef('finanzas_residentes', finRes.id)(admin), finRes));
    await allowed('admin edita el vecino desde finanzas', () => updateDoc(doc(admin.db, `condominios/${A}/usuarios/u-ana`), { phone: '+50255555678', updatedAt: new Date().toISOString() }));
    await allowed('residente nuevo en finanzas crea el vecino con su codigo', () => {
        const batch = writeBatch(admin.db);
        const now = new Date().toISOString();
        batch.set(doc(admin.db, 'codigos/VF777'), { condominioId: A, userId: '1731000000000', role: 'vecino', createdAt: now });
        batch.set(doc(admin.db, `condominios/${A}/usuarios/1731000000000`), { id: '1731000000000', condominioId: A, name: 'Vecino Desde Finanzas', role: 'vecino', casa: '013', phone: '', email: '', paymentStatus: 'al_dia', morosoSince: null, active: true, createdAt: now, updatedAt: now });
        batch.set(finRef('finanzas_residentes', '1731000000000')(admin), { id: '1731000000000', dpi: '999', createdAt: now, updated_at: now });
        return batch.commit();
    });
    equal('el vecino creado desde finanzas puede entrar', (await httpsCallable(nobody.functions, 'login')({ code: 'VF777' })).data.role, 'vecino');
    // Cuota del mes (pedido del usuario el 2026-12-08): optIn, tambien para el administrador; el Master se la marca
    await denied('Cuota del mes: sin marcarsela, ni el administrador aplica la cuota del mes (cuota automatica)', () => setDoc(finRef('finanzas_movimientos', finTx.id)(admin), finTx));
    await allowed('el Master le marca la Cuota del mes al administrador', () => updateDoc(doc(master.db, `condominios/${A}/usuarios/u-fernando`), { privilegios: { 'finanzas.cuotas_mes': true } }));
    await allowed('admin registra un cargo', () => setDoc(finRef('finanzas_movimientos', finTx.id)(admin), finTx));
    await allowed('admin registra un pago con comprobante', () => setDoc(finRef('finanzas_movimientos', '1730000000099')(admin), { id: '1730000000099', type: 'income', amount: 500, concept: 'Cuota', resiId: finRes.id, receiptNum: 'AG-0001', receiptImg: 'data:image/jpeg;base64,AAAA', date: new Date().toISOString(), updated_at: new Date().toISOString() }));
    await allowed('admin anula un movimiento', () => setDoc(finRef('finanzas_movimientos', finTx.id)(admin), { ...finTx, deleted: true, updated_at: new Date().toISOString() }));
    await denied('admin no borra movimientos', () => deleteDoc(finRef('finanzas_movimientos', finTx.id)(admin)));
    await denied('movimiento sin id es rechazado', () => setDoc(finRef('finanzas_movimientos', 'sin-id')(admin), { type: 'income', amount: 1 }));
    await denied('comprobante demasiado grande es rechazado', () => setDoc(finRef('finanzas_movimientos', 'grande')(admin), { id: 'grande', type: 'income', amount: 1, receiptImg: 'x'.repeat(950000) }));
    await allowed('admin guarda la configuracion', () => setDoc(finRef('finanzas_config', 'oikos_settings')(admin), { currency: 'GTQ', fee: 500, chargeDay: 1, updated_at: new Date().toISOString() }));
    await denied('configuracion con otro nombre es rechazada', () => setDoc(finRef('finanzas_config', 'otra')(admin), { currency: 'GTQ' }));
    await allowed('admin lee el sistema financiero', async () => {
        const snap = await getDocs(collection(admin.db, `condominios/${A}/finanzas_movimientos`));
        if (snap.size !== 2) throw new Error(`esperaba 2, hay ${snap.size}`);
    });
    await allowed('auditor lee el sistema financiero', async () => {
        await getDocs(collection(auditor.db, `condominios/${A}/finanzas_residentes`));
        await getDocs(collection(auditor.db, `condominios/${A}/finanzas_movimientos`));
        await getDoc(finRef('finanzas_config', 'oikos_settings')(auditor));
    });
    await denied('auditor no escribe en el sistema financiero', () => setDoc(finRef('finanzas_movimientos', 'aud-1')(auditor), { id: 'aud-1', type: 'income', amount: 1 }));
    await denied('auditor no cambia la configuracion financiera', () => setDoc(finRef('finanzas_config', 'oikos_settings')(auditor), { currency: 'USD' }));
    await allowed('master lee el sistema financiero', () => getDocs(collection(master.db, `condominios/${A}/finanzas_movimientos`)));
    await denied('master no escribe en el sistema financiero', () => setDoc(finRef('finanzas_movimientos', 'mas-1')(master), { id: 'mas-1', type: 'income', amount: 1 }));
    await denied('guardia no lee el sistema financiero', () => getDocs(collection(guard.db, `condominios/${A}/finanzas_movimientos`)));
    await denied('guardia no ve el DPI ni las notas de los vecinos', () => getDoc(finRef('finanzas_residentes', 'u-ana')(guard)));
    await denied('vecino no lee el sistema financiero', () => getDocs(collection(ana.db, `condominios/${A}/finanzas_residentes`)));
    // Con "Mi ficha" (vecino.ficha, de siempre para vecinos) lee su propio registro; el de otros y la lista, no
    await allowed('vecino ve su propio registro financiero (Mi ficha)', () => getDoc(finRef('finanzas_residentes', finRes.id)(ana)));
    const luciaFin = await loginAs('LL200');
    await denied('admin de otro condominio no lee', () => getDocs(collection(luciaFin.db, `condominios/${A}/finanzas_movimientos`)));
    await denied('admin de otro condominio no escribe', () => setDoc(finRef('finanzas_movimientos', 'ajeno')(luciaFin), { id: 'ajeno', type: 'income', amount: 1 }));
    await allowed('admin de otro condominio usa el suyo', () => setDoc(doc(luciaFin.db, `condominios/${B}/finanzas_config/oikos_settings`), { currency: 'GTQ' }));

    // ───────── Bancos: cuentas, movimientos hechos a mano y cuenta favorita ─────────
    console.log('\nBancos');
    const nowIso = () => new Date().toISOString();
    const bankAcc = (id, extra) => ({ id, bankName: 'Banco Industrial', accountNumber: '123-456', accountType: 'monetaria', currency: 'GTQ', openingBalance: 1500, openedAt: nowIso(), active: true, created_at: nowIso(), updated_at: nowIso(), created_by: 'u-admin', ...(extra || {}) });
    const bankMov = (id, extra) => ({ id, accountId: 'banco-1', direction: 'in', amount: 250, type: 'deposito', concept: 'Deposito de caja', date: nowIso(), created_at: nowIso(), updated_at: nowIso(), created_by: 'u-admin', ...(extra || {}) });
    // El id del administrador en su sesion (las reglas piden que la cuenta y el movimiento queden a su nombre)
    const adminUid = admin.auth.currentUser.uid;
    const accA = (id, extra) => bankAcc(id, { created_by: adminUid, ...(extra || {}) });
    const movA = (id, extra) => bankMov(id, { created_by: adminUid, ...(extra || {}) });
    await allowed('admin abre una cuenta bancaria (la fecha de apertura es la de ahora)', () => setDoc(finRef('finanzas_bancos', 'banco-1')(admin), accA('banco-1')));
    await denied('nadie abre una cuenta con fecha de apertura de antes (meteria pagos viejos)', () => setDoc(finRef('finanzas_bancos', 'banco-viejo')(admin), accA('banco-viejo', { openedAt: new Date(Date.now() - 86400000).toISOString() })));
    await denied('una cuenta queda a nombre de quien la abre', () => setDoc(finRef('finanzas_bancos', 'banco-otro')(admin), accA('banco-otro', { created_by: 'u-otro' })));
    await denied('una cuenta sin banco es rechazada', () => setDoc(finRef('finanzas_bancos', 'banco-sin')(admin), accA('banco-sin', { bankName: '' })));
    await denied('una cuenta no trae campos de mas (p. ej. un saldo guardado)', () => setDoc(finRef('finanzas_bancos', 'banco-saldo')(admin), accA('banco-saldo', { balance: 99999 })));
    await allowed('admin abre una segunda cuenta', () => setDoc(finRef('finanzas_bancos', 'banco-2')(admin), accA('banco-2', { bankName: 'Banrural', accountNumber: '999' })));
    await allowed('admin cambia el nombre de la cuenta', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(admin), { accountName: 'Cuotas', updated_at: nowIso() }));
    // Saldo de inicio (2026-12-02): se corrige, pero solo con su motivo, quien y cuando
    const opening = (extra) => ({ openingBalance: 10000, openingReason: 'Saldo del estado de cuenta del banco', openingChangedAt: nowIso(), openingChangedBy: adminUid, openingChangedByName: 'Admin', updated_at: nowIso(), ...(extra || {}) });
    await denied('el saldo de inicio no se cambia sin motivo, quien y cuando', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(admin), { openingBalance: 999999, updated_at: nowIso() }));
    await denied('el saldo de inicio no se cambia con un motivo de menos de 3 letras', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(admin), opening({ openingReason: 'x' })));
    await denied('el saldo de inicio no queda a nombre de otra persona', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(admin), opening({ openingChangedBy: 'u-otro' })));
    await denied('el saldo de inicio no se cambia con una fecha de antes', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(admin), opening({ openingChangedAt: '2026-01-01T00:00:00.000Z' })));
    await denied('el saldo de inicio no es texto', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(admin), opening({ openingBalance: '10000' })));
    await allowed('admin corrige el saldo de inicio con su motivo', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(admin), opening()));
    await allowed('admin lo vuelve a corregir (otro motivo, otra hora)', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(admin), opening({ openingBalance: 12500.5, openingReason: 'Faltaba un deposito' })));
    await denied('cambiar solo el motivo sin registrar la hora del cambio', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(admin), { openingReason: 'Otro motivo', updated_at: nowIso() }));
    equal('el saldo de inicio queda con su motivo y quien lo cambio', await getDoc(finRef('finanzas_bancos', 'banco-1')(admin)).then((d) => [d.data().openingBalance, d.data().openingReason, d.data().openingChangedBy === adminUid]), [12500.5, 'Faltaba un deposito', true]);
    // Movimientos anteriores a la cuenta (2026-12-15): desde que dia recibe lo registrado antes de abrirla, con motivo, quien y cuando
    const hist = (extra) => ({ historyFrom: '2026-01-01', historyReason: 'Pagos y gastos del ano registrados antes de abrir la cuenta', historyChangedAt: nowIso(), historyChangedBy: adminUid, historyChangedByName: 'Admin', updated_at: nowIso(), ...(extra || {}) });
    await denied('los movimientos anteriores no se incluyen sin motivo, quien y cuando', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(admin), { historyFrom: '2026-01-01', updated_at: nowIso() }));
    await denied('los movimientos anteriores no se incluyen con una fecha que no es AAAA-MM-DD', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(admin), hist({ historyFrom: '01/01/2026' })));
    await denied('los movimientos anteriores no quedan a nombre de otra persona', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(admin), hist({ historyChangedBy: 'u-otro' })));
    await denied('los movimientos anteriores no se cambian con una hora de antes', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(admin), hist({ historyChangedAt: '2026-01-01T00:00:00.000Z' })));
    await denied('los movimientos anteriores no se cambian con un motivo de menos de 3 letras', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(admin), hist({ historyReason: 'no' })));
    await denied('el auditor (sin "Abrir y editar cuentas") no incluye movimientos anteriores', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(auditor), hist({ historyChangedBy: auditor.auth.currentUser.uid })));
    await denied('la regla de lo que entra no trae claves de mas', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(admin), hist({ historyRule: { income: true, todo: true } })));
    await denied('la regla de lo que entra son si o no', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(admin), hist({ historyRule: { income: 'si' } })));
    await allowed('admin incluye solo los pagos registrados en Finanzas con foto', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(admin), hist({ historyRule: { income: true, expense: false, manualOnly: true, withPhoto: true } })));
    await allowed('admin incluye los movimientos anteriores desde el 1 de enero', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(admin), hist({ historyRule: { income: true, expense: true, manualOnly: false, withPhoto: false } })));
    await allowed('admin deja de incluirlos (fecha en blanco, con su motivo)', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(admin), hist({ historyFrom: '', historyReason: 'Se incluyeron por error' })));
    equal('la cuenta queda con su fecha, motivo y quien lo cambio', await getDoc(finRef('finanzas_bancos', 'banco-1')(admin)).then((d) => [d.data().historyFrom, d.data().historyReason, d.data().historyChangedBy === adminUid]), ['', 'Se incluyeron por error', true]);
    await denied('la fecha de apertura no se cambia', () => updateDoc(finRef('finanzas_bancos', 'banco-1')(admin), { openedAt: '2020-01-01T00:00:00.000Z', updated_at: nowIso() }));
    await denied('una cuenta no se borra', () => deleteDoc(finRef('finanzas_bancos', 'banco-2')(admin)));
    await allowed('auditor lee las cuentas', () => getDocs(collection(auditor.db, `condominios/${A}/finanzas_bancos`)));
    await denied('auditor no abre cuentas', () => setDoc(finRef('finanzas_bancos', 'banco-aud')(auditor), bankAcc('banco-aud')));
    await denied('guardia no lee los bancos', () => getDocs(collection(guard.db, `condominios/${A}/finanzas_bancos`)));
    await denied('admin de otro condominio no lee los bancos', () => getDocs(collection(luciaFin.db, `condominios/${A}/finanzas_bancos`)));
    await allowed('admin registra un deposito', () => setDoc(finRef('finanzas_bancos_movs', 'mov-1')(admin), movA('mov-1')));
    await denied('un movimiento de monto cero es rechazado', () => setDoc(finRef('finanzas_bancos_movs', 'mov-cero')(admin), movA('mov-cero', { amount: 0 })));
    await denied('un movimiento de una cuenta que no existe es rechazado', () => setDoc(finRef('finanzas_bancos_movs', 'mov-sin')(admin), movA('mov-sin', { accountId: 'no-existe' })));
    await denied('un movimiento no nace anulado ni con campos de mas', () => setDoc(finRef('finanzas_bancos_movs', 'mov-raro')(admin), movA('mov-raro', { deleted: true })));
    await denied('un movimiento no se edita', () => updateDoc(finRef('finanzas_bancos_movs', 'mov-1')(admin), { amount: 9999, updated_at: nowIso() }));
    await denied('anular pide el motivo', () => updateDoc(finRef('finanzas_bancos_movs', 'mov-1')(admin), { deleted: true, deleted_at: nowIso(), deleted_by: adminUid, updated_at: nowIso() }));
    await allowed('admin anula un movimiento con su motivo', () => updateDoc(finRef('finanzas_bancos_movs', 'mov-1')(admin), { deleted: true, deleted_at: nowIso(), deleted_reason: 'Duplicado', deleted_by: adminUid, deleted_by_name: 'Admin', updated_at: nowIso() }));
    await denied('una anulacion no se devuelve', () => updateDoc(finRef('finanzas_bancos_movs', 'mov-1')(admin), { deleted: false, updated_at: nowIso() }));
    await denied('un movimiento no se borra', () => deleteDoc(finRef('finanzas_bancos_movs', 'mov-1')(admin)));
    await denied('auditor no registra movimientos', () => setDoc(finRef('finanzas_bancos_movs', 'mov-aud')(auditor), bankMov('mov-aud')));
    await denied('la cuenta favorita no se escribe desde el navegador', () => setDoc(finRef('finanzas_config', 'bancos')(admin), { favorites: [{ accountId: 'banco-2', from: nowIso() }] }));
    const setFavorite = (c, data) => httpsCallable(c.functions, 'setFavoriteBank')(data);
    await denied('auditor no cambia la cuenta favorita', () => setFavorite(auditor, { accountId: 'banco-2', code: 'VS104' }));
    await denied('admin con un codigo equivocado no cambia la favorita', () => setFavorite(admin, { accountId: 'banco-2', code: 'ZZ999' }));
    await denied('admin con el codigo de otra persona no cambia la favorita', () => setFavorite(admin, { accountId: 'banco-2', code: 'VA101' }));
    const favResult = await setFavorite(admin, { accountId: 'banco-2', code: 'vf100' });
    equal('admin con su codigo cambia la favorita: queda la primera (desde su apertura) y la nueva (desde ahora)', favResult.data.favorites.map((f) => [f.accountId, f.by === 'apertura' ? 'apertura' : (f.by === adminUid ? 'admin' : f.by)]), [['banco-1', 'apertura'], ['banco-2', 'admin']]);
    const refusedWith = async (name, fn, code) => {
        try { await fn(); record(name, false, '-> se esperaba rechazado y fue permitido'); }
        catch (e) { record(name, String(e.code || '').includes(code), `-> error inesperado: ${e.code || e.message}`); }
    };
    await refusedWith('la misma cuenta no se vuelve a hacer favorita', () => setFavorite(admin, { accountId: 'banco-2', code: 'VF100' }), 'failed-precondition');
    // Su sesion es de su condominio: la cuenta de otro condominio para el no existe
    await refusedWith('el admin de otro condominio no cambia la favorita de este', () => setFavorite(luciaFin, { accountId: 'banco-1', code: 'LL200' }), 'not-found');
    await allowed('auditor lee el historial de la favorita', () => getDoc(finRef('finanzas_config', 'bancos')(auditor)));
    await waitFor('la bitacora anota la cuenta abierta y la anulacion', async () => {
        const snap = await getDocs(collection(admin.db, `condominios/${A}/bitacora`));
        const entries = snap.docs.map((d) => d.data());
        return entries.some((e) => e.collection === 'finanzas_bancos' && e.docId === 'banco-1' && e.action === 'crear')
            && entries.some((e) => e.collection === 'finanzas_bancos_movs' && e.docId === 'mov-1' && e.action === 'anular')
            && entries.some((e) => e.collection === 'finanzas_config' && e.docId === 'bancos');
    });

    // ───────── Chat de WhatsApp con los residentes (functions/src/whatsapp-chat.js) ─────────
    console.log('\nChat de WhatsApp');
    const sendChat = (c, data) => httpsCallable(c.functions, 'sendChatMessage')(data);
    const ANA_TEL = '50255555678';
    const chatSent = await sendChat(admin, { residentId: 'u-ana', text: 'Hola Ana, prueba del chat' });
    equal('el administrador le escribe a un residente por su ficha (WhatsApp simulado): va al telefono de la ficha', [chatSent.data.ok, chatSent.data.chatId], [true, ANA_TEL]);
    await allowed('el administrador lee los chats de su condominio', () => getDocs(collection(admin.db, `condominios/${A}/whatsapp_chats`)));
    await allowed('y sus mensajes', () => getDocs(collection(admin.db, `condominios/${A}/whatsapp_chats/${ANA_TEL}/wa_mensajes`)));
    await denied('un vecino no lee los chats', () => getDocs(collection(ana.db, `condominios/${A}/whatsapp_chats`)));
    await denied('el auditor no lee los chats (el privilegio es solo del administrador)', () => getDocs(collection(auditor.db, `condominios/${A}/whatsapp_chats`)));
    await denied('el admin de otro condominio no lee estos chats', () => getDocs(collection(luciaFin.db, `condominios/${A}/whatsapp_chats`)));
    await denied('nadie escribe un chat desde el navegador', () => setDoc(doc(admin.db, `condominios/${A}/whatsapp_chats/${ANA_TEL}`), { unread: 0 }, { merge: true }));
    await denied('ni un mensaje', () => setDoc(doc(admin.db, `condominios/${A}/whatsapp_chats/${ANA_TEL}/wa_mensajes/falso`), { body: 'falso', fromMe: false }));
    await denied('los mensajes de numeros que no son de nadie solo los lee el master', () => getDocs(collection(admin.db, 'whatsapp_sin_asignar')));
    await denied('un vecino no envia por el WhatsApp del condominio', () => sendChat(ana, { chatId: ANA_TEL, text: 'Hola' }));
    await denied('ni el auditor', () => sendChat(auditor, { residentId: 'u-ana', text: 'Hola' }));
    await refusedWith('el admin de otro condominio no le escribe a un chat de este', () => sendChat(luciaFin, { chatId: ANA_TEL, text: 'Hola' }), 'not-found');
    await refusedWith('no se le escribe a un numero cualquiera', () => sendChat(admin, { chatId: '50299990000', text: 'Hola' }), 'not-found');
    const chatRead = await httpsCallable(admin.functions, 'markChatRead')({ chatId: ANA_TEL });
    equal('marcar como leido funciona', chatRead.data.ok, true);
    // Borrar un mensaje enviado (2026-12-10): solo para quien lo borra o, con su privilegio, para todos (lo decide el servidor)
    const delChat = (c, data) => httpsCallable(c.functions, 'deleteChatMessage')(data);
    const chatMsg = () => getDoc(doc(admin.db, `condominios/${A}/whatsapp_chats/${ANA_TEL}/wa_mensajes/${chatSent.data.id}`)).then((d) => d.data());
    const delMine = await delChat(admin, { chatId: ANA_TEL, messageId: chatSent.data.id, scope: 'yo' });
    equal('el administrador borra un mensaje solo para el: queda oculto para su usuario y sigue en la base', [delMine.data.ok, delMine.data.changed, Object.keys((await chatMsg()).hiddenFor), (await chatMsg()).body], [true, true, [admin.auth.currentUser.uid], 'Hola Ana, prueba del chat']);
    equal('y lo restaura', [(await delChat(admin, { chatId: ANA_TEL, messageId: chatSent.data.id, scope: 'yo', restore: true })).data.restored, Object.keys((await chatMsg()).hiddenFor)], [true, []]);
    await denied('un vecino no borra mensajes del chat', () => delChat(ana, { chatId: ANA_TEL, messageId: chatSent.data.id, scope: 'yo' }));
    await denied('ni el auditor', () => delChat(auditor, { chatId: ANA_TEL, messageId: chatSent.data.id, scope: 'todos' }));
    await refusedWith('el admin de otro condominio no borra un mensaje de este', () => delChat(luciaFin, { chatId: ANA_TEL, messageId: chatSent.data.id, scope: 'todos' }), 'not-found');
    await allowed('el Master le quita al administrador «Borrar mensajes del chat para todos»', () => updateDoc(doc(master.db, `condominios/${A}/usuarios/u-fernando`), { privilegios: { 'finanzas.cuotas_mes': true, 'finanzas.whatsapp_chat_borrar': false } }));
    await refusedWith('sin ese privilegio no borra para todos', () => delChat(admin, { chatId: ANA_TEL, messageId: chatSent.data.id, scope: 'todos' }), 'permission-denied');
    equal('pero si solo para el', (await delChat(admin, { chatId: ANA_TEL, messageId: chatSent.data.id, scope: 'yo' })).data.changed, true);
    await allowed('el Master se lo devuelve', () => updateDoc(doc(master.db, `condominios/${A}/usuarios/u-fernando`), { privilegios: { 'finanzas.cuotas_mes': true } }));
    const delAll = await delChat(admin, { chatId: ANA_TEL, messageId: chatSent.data.id, scope: 'todos' });
    const goneMsg = await chatMsg();
    equal('con el privilegio lo borra para todos: queda quien lo borro, y el mensaje no se borra de la base', [delAll.data.ok, delAll.data.changed, goneMsg.deleted.byId, !!goneMsg.deleted.at, goneMsg.body], [true, true, admin.auth.currentUser.uid, true, 'Hola Ana, prueba del chat']);
    await denied('nadie marca un mensaje como borrado desde el navegador', () => setDoc(doc(admin.db, `condominios/${A}/whatsapp_chats/${ANA_TEL}/wa_mensajes/${chatSent.data.id}`), { deleted: null }, { merge: true }));
    equal('y lo restaura para todos (queda el rastro)', [(await delChat(admin, { chatId: ANA_TEL, messageId: chatSent.data.id, scope: 'todos', restore: true })).data.restored, (await chatMsg()).deleted, (await chatMsg()).deletedLog.length], [true, null, 1]);

    // ───────── Mora automatica: el Sistema Financiero decide el estado de pago ─────────
    console.log('\nMora automatica');
    const condoA = () => getDoc(doc(admin.db, `condominios/${A}`)).then((d) => d.data());
    const vecinoA = (id) => getDoc(doc(admin.db, `condominios/${A}/usuarios/${id}`)).then((d) => d.data());
    await waitFor('el primer cargo activa la mora automatica del condominio', async () => (await condoA()).moraAutomatica === true);
    await waitFor('el servidor prepara los datos financieros de cada vecino', async () => {
        const extra = await getDoc(finRef('finanzas_residentes', 'u-maria')(admin));
        return extra.exists() && extra.data().feeFrom === periodMonthsAgo(0);
    });
    await waitFor('en modo automatico el servidor genera la cuota del mes', async () => {
        const fee = await getDoc(finRef('finanzas_movimientos', `fee_u-maria_${periodMonthsAgo(0)}`)(admin));
        return fee.exists() && fee.data().serverGenerated === true && fee.data().amount === 500 && fee.data().type === 'charge';
    });
    await waitFor('una sola cuota vencida no lo hace moroso para la garita', async () => (await vecinoA('u-maria')).paymentStatus === 'al_dia');

    // Ana: dos cuotas vencidas de 750 (ya tiene un pago de 500) -> debe 1000, mas de una cuota. De hace 3 y 2 meses: la del mes
    // pasado sigue en su plazo hasta el dia 5 de este mes (35 dias), y del 1 al 5 de cada mes no estaria vencida
    const now = new Date().toISOString();
    for (const [i, period] of [[1, periodMonthsAgo(3)], [2, periodMonthsAgo(2)]]) {
        await setDoc(finRef('finanzas_movimientos', `mora_test_${i}`)(admin), { id: `mora_test_${i}`, date: now, type: 'charge', kind: 'fee', period, amount: 750, concept: 'Cuota de prueba', resiId: 'u-ana', created_at: now, updated_at: now });
    }
    const anaMorosa = await waitFor('dos cuotas vencidas: el vecino queda moroso', async () => {
        const v = await vecinoA('u-ana');
        return v.paymentStatus === 'moroso' && v.morosoSince ? v : null;
    });
    await denied('con mora automatica el admin no cambia el estado de pago a mano', () => updateDoc(doc(admin.db, `condominios/${A}/usuarios/u-ana`), { paymentStatus: 'al_dia', morosoSince: null }));
    // Un moroso sin gracia no entra ni registrando su propia placa como visita
    await updateDoc(doc(master.db, `condominios/${A}`), { reminderEnabled: false });
    await setDoc(doc(ana.db, `condominios/${A}/visitas/vis-self`), { id: 'vis-self', condominioId: A, userId: 'u-ana', visitorName: 'Yo mismo', visitorInfo: '', vehiclePlate: 'P-SELF01', plateNorm: 'PSELF01', visitDate: localDate(0), visitTime: null, casa: 'Casa 12', qrCode: 'VISSELF', status: 'pending', visitType: null, endDate: null, enteredAt: null, createdAt: now });
    r = await camera({ condominioId: A }, itms('PSELF01'));
    equal('la camara no abre a la "visita" de un moroso sin gracia', [r.body.Command, /MOROSO/i.test(r.body.Reason || '')], ['Close', true]);
    await updateDoc(doc(master.db, `condominios/${A}`), { reminderEnabled: true });
    await setDoc(doc(ana.db, `condominios/${A}/visitas/vis-self3`), { id: 'vis-self3', condominioId: A, userId: 'u-ana', visitorName: 'Yo mismo', visitorInfo: '', vehiclePlate: 'P-SELF03', plateNorm: 'PSELF03', visitDate: localDate(0), visitTime: null, casa: 'Casa 12', qrCode: 'VISSELF3', status: 'pending', visitType: null, endDate: null, enteredAt: null, createdAt: now });
    r = await camera({ condominioId: A }, itms('PSELF03'));
    equal('con gracia, la visita del moroso entra con aviso de mora', [r.body.Command, /MOROSO/i.test(r.body.Reason || '')], ['Open', true]);
    await updateDoc(doc(admin.db, `condominios/${A}/usuarios/u-ana`), { active: false });
    await setDoc(doc(admin.db, `condominios/${A}/visitas/vis-self2`), { id: 'vis-self2', condominioId: A, userId: 'u-ana', visitorName: 'Otra', visitorInfo: '', vehiclePlate: 'P-SELF02', plateNorm: 'PSELF02', visitDate: localDate(0), visitTime: null, casa: 'Casa 12', qrCode: 'VISSELF2', status: 'pending', visitType: null, endDate: null, enteredAt: null, createdAt: now });
    r = await camera({ condominioId: A }, itms('PSELF02'));
    equal('la camara no abre a la visita de un vecino desactivado', [r.body.Command, /inactivo/i.test(r.body.Reason || '')], ['Close', true]);
    await updateDoc(doc(admin.db, `condominios/${A}/usuarios/u-ana`), { active: true });
    await allowed('el admin sigue editando los demas datos del vecino', () => updateDoc(doc(admin.db, `condominios/${A}/usuarios/u-ana`), { casa: 'Casa 12', updatedAt: new Date().toISOString() }));

    await setDoc(doc(admin.db, `condominios/${A}/vehiculos/veh-ana-fin`), { id: 'veh-ana-fin', condominioId: A, userId: 'u-ana', plate: 'P-321FIN', plateNorm: 'P321FIN', brand: '', model: '', color: '', marbeteCode: 'MARFIN1', createdAt: now });
    r = await camera({ condominioId: A }, itms('P321FIN'));
    equal('la camara lo deja pasar con aviso de mora', [r.body.Command, /MOROSO/.test(r.body.Reason || '')], ['Open', true]);

    await setDoc(finRef('finanzas_movimientos', 'mora_test_pago')(admin), { id: 'mora_test_pago', date: now, type: 'income', amount: 1000, concept: 'Pago', resiId: 'u-ana', receiptNum: 'AG-0002', created_at: now, updated_at: now });
    await waitFor('al pagar vuelve a estar al dia al instante', async () => {
        const v = await vecinoA('u-ana');
        return v.paymentStatus === 'al_dia' && v.morosoSince === null;
    });
    await setDoc(doc(admin.db, `condominios/${A}/vehiculos/veh-ana-fin2`), { id: 'veh-ana-fin2', condominioId: A, userId: 'u-ana', plate: 'P-654FIN', plateNorm: 'P654FIN', brand: '', model: '', color: '', marbeteCode: 'MARFIN2', createdAt: now });
    r = await camera({ condominioId: A }, itms('P654FIN'));
    equal('ya al dia, la camara abre normal', [r.body.Command, /Vecino permanente/.test(r.body.Reason || '')], ['Open', true]);
    equal('el moroso conservo su fecha de inicio mientras estuvo en mora', typeof (anaMorosa && anaMorosa.morosoSince), 'string');
    // Un vecino quitado del Sistema Financiero (deleted en finanzas_residentes) deja de ser moroso: la garita lo deja pasar
    {
        const b = writeBatch(admin.db);
        b.set(doc(admin.db, 'codigos/VQ900'), { condominioId: A, userId: 'u-quitado', role: 'vecino', createdAt: now });
        b.set(doc(admin.db, `condominios/${A}/usuarios/u-quitado`), { id: 'u-quitado', condominioId: A, name: 'Vecino Quitado', role: 'vecino', casa: 'Casa 90', phone: '', email: '', paymentStatus: 'al_dia', morosoSince: null, active: true, createdAt: '2020-01-01T00:00:00.000Z' });
        await b.commit();
        for (const [i, period] of [[1, periodMonthsAgo(3)], [2, periodMonthsAgo(2)]]) {
            await setDoc(finRef('finanzas_movimientos', `quit_fee_${i}`)(admin), { id: `quit_fee_${i}`, date: now, type: 'charge', kind: 'fee', period, amount: 500, concept: 'Cuota', resiId: 'u-quitado', created_at: now, updated_at: now });
        }
        await waitFor('un vecino con dos cuotas vencidas queda moroso', async () => (await vecinoA('u-quitado')).paymentStatus === 'moroso');
        await setDoc(finRef('finanzas_residentes', 'u-quitado')(admin), { id: 'u-quitado', deleted: true, updated_at: now }, { merge: true });
        await setDoc(finRef('finanzas_movimientos', 'quit_touch')(admin), { id: 'quit_touch', date: now, type: 'charge', kind: 'extra', amount: 1, concept: 'Disparador', resiId: 'u-quitado', created_at: now, updated_at: now });
        await waitFor('quitado del Sistema Financiero en OIKOS, vuelve a estar al dia (no se le cobra)', async () => (await vecinoA('u-quitado')).paymentStatus === 'al_dia');
    }

    // ───────── Rondas (traido de SISDEL RONDIN) ─────────
    console.log('\nRondas');
    const sup = await loginAs('VO105');
    equal('supervisor entra al panel de rondas', [sup.login.role, sup.login.redirect], ['supervisor', 'rondin/']);
    const rref = (c, col, id) => doc(c.db, `condominios/${A}/${col}/${id}`);
    const rcol = (c, col) => collection(c.db, `condominios/${A}/${col}`);
    const ts = () => new Date().toISOString();
    // Formato de SISDEL RONDIN (rondin/js/sisdel-api.js): company_id, guard_id..., fechas 'AAAA-MM-DD HH:MM:SS'
    const sqlTs = () => ts().replace('T', ' ').slice(0, 19);

    await allowed('el vecino lee la configuracion de RONDIN', () => getDoc(rref(ana, 'rondas_config', 'general')));
    equal('el boton de panico de vecinos viene activado en el seed', (await getDoc(rref(ana, 'rondas_config', 'general'))).data().neighbor_panic_enabled, 1);
    await allowed('el supervisor cambia la configuracion de RONDIN', () => setDoc(rref(sup, 'rondas_config', 'general'), { company_id: A, neighbor_panic_enabled: 1, updated_at: sqlTs() }, { merge: true }));
    await denied('el guardia no cambia la configuracion', () => setDoc(rref(guard, 'rondas_config', 'general'), { company_id: A, neighbor_panic_enabled: 0 }, { merge: true }));
    await denied('el auditor no cambia la configuracion', () => setDoc(rref(auditor, 'rondas_config', 'general'), { company_id: A, neighbor_panic_enabled: 0 }, { merge: true }));
    await denied('otra configuracion distinta de general es rechazada', () => setDoc(rref(admin, 'rondas_config', 'otra'), { company_id: A }));

    const rutaTest = {
        id: 'ruta-test', company_id: A, name: 'Ruta de prueba', status: 'ACTIVE', color: '#3B82F6', route_code: 'R-900',
        checkpoints: [{ id: 'cp1', route_id: 'ruta-test', name: 'Punto 1', latitude: 14.5, longitude: -90.4, radius_meters: 25, checkpoint_order: 1, is_mandatory: 1, status: 'ACTIVE' }],
        round_config: null, created_at: sqlTs(), updated_at: sqlTs()
    };
    await allowed('supervisor crea una ruta', () => setDoc(rref(sup, 'rondas_rutas', 'ruta-test'), rutaTest));
    await allowed('admin edita la ruta', () => updateDoc(rref(admin, 'rondas_rutas', 'ruta-test'), { name: 'Ruta de prueba 2' }));
    await denied('guardia no crea rutas', () => setDoc(rref(guard, 'rondas_rutas', 'ruta-mala'), { ...rutaTest, id: 'ruta-mala' }));
    await denied('auditor no crea rutas', () => setDoc(rref(auditor, 'rondas_rutas', 'ruta-mala'), { ...rutaTest, id: 'ruta-mala' }));
    await denied('ruta marcada de otro condominio es rechazada', () => setDoc(rref(sup, 'rondas_rutas', 'ruta-mala'), { ...rutaTest, id: 'ruta-mala', company_id: B }));
    await allowed('guardia ve las rutas', () => getDocs(rcol(guard, 'rondas_rutas')));
    await allowed('auditor ve las rutas', () => getDocs(rcol(auditor, 'rondas_rutas')));
    await denied('vecino no ve las rutas', () => getDocs(rcol(ana, 'rondas_rutas')));
    await denied('admin de otro condominio no ve las rutas', () => getDocs(rcol(luciaFin, 'rondas_rutas')));

    await allowed('guardia ve sus asignaciones', async () => {
        const snap = await getDocs(query(rcol(guard, 'rondas_asignaciones'), where('guard_id', '==', 'u-pedro')));
        if (snap.size !== 1) throw new Error(`esperaba 1, hay ${snap.size}`);
    });
    await denied('guardia no ve las asignaciones de todos', () => getDocs(rcol(guard, 'rondas_asignaciones')));
    const asig = { id: 'asig-test', company_id: A, route_id: 'ruta-test', guard_id: 'u-pedro', shift_type: '12H_DIA', date_start: localDate(40), date_end: localDate(45), hour_start: '08:00', hour_end: '20:00', status: 'ACTIVE', created_at: sqlTs() };
    await allowed('supervisor asigna una ruta', () => setDoc(rref(sup, 'rondas_asignaciones', 'asig-test'), asig));
    await denied('guardia no se asigna rutas', () => setDoc(rref(guard, 'rondas_asignaciones', 'asig-mala'), { ...asig, id: 'asig-mala' }));
    await allowed('supervisor quita la asignacion', () => deleteDoc(rref(sup, 'rondas_asignaciones', 'asig-test')));

    const turno = { id: 'turno-test', company_id: A, guard_id: 'u-pedro', supervisor_id: 'u-pedro', route_id: 'ruta-test', scheduled_start: sqlTs(), scheduled_end: null, actual_start: null, status: 'SCHEDULED', created_at: sqlTs() };
    await allowed('guardia crea su turno', () => setDoc(rref(guard, 'rondas_turnos', 'turno-test'), turno));
    await denied('guardia no crea turno a nombre de otro', () => setDoc(rref(guard, 'rondas_turnos', 'turno-malo'), { ...turno, id: 'turno-malo', guard_id: 'u-otro' }));
    await denied('vecino no crea turnos', () => setDoc(rref(ana, 'rondas_turnos', 'turno-malo'), { ...turno, id: 'turno-malo', guard_id: 'u-ana' }));
    await allowed('guardia hace check-in en su turno', () => updateDoc(rref(guard, 'rondas_turnos', 'turno-test'), { actual_start: sqlTs(), checkin_lat: 14.5, checkin_lng: -90.4, status: 'ACTIVE' }));
    await denied('guardia no pasa su turno a otro', () => updateDoc(rref(guard, 'rondas_turnos', 'turno-test'), { guard_id: 'u-otro' }));
    await allowed('guardia lee su turno activo', () => getDocs(query(rcol(guard, 'rondas_turnos'), where('guard_id', '==', 'u-pedro'), where('status', '==', 'ACTIVE'))));
    await denied('guardia no lee los turnos de todos', () => getDocs(rcol(guard, 'rondas_turnos')));
    const ronda = { id: 'ronda-test', company_id: A, shift_id: 'turno-test', route_id: 'ruta-test', guard_id: 'u-pedro', round_number: 1, started_at: sqlTs(), completed_at: null, score: 0, status: 'IN_PROGRESS', created_at: sqlTs() };
    await allowed('guardia inicia una ronda', () => setDoc(rref(guard, 'rondas_rondas', 'ronda-test'), ronda));
    await denied('una ronda nueva no nace completada', () => setDoc(rref(guard, 'rondas_rondas', 'ronda-mala'), { ...ronda, id: 'ronda-mala', status: 'COMPLETED' }));
    const visita = { id: 'visita-test', company_id: A, round_id: 'ronda-test', shift_id: 'turno-test', route_id: 'ruta-test', checkpoint_id: 'cp1', checkpoint_name: 'Punto 1', guard_id: 'u-pedro', guard_name: 'Pedro', arrived_at: sqlTs(), latitude: 14.5, longitude: -90.4, distance_to_checkpoint: 3, status: 'VALID', created_at: sqlTs() };
    await allowed('guardia marca un punto', () => setDoc(rref(guard, 'rondas_visitas', 'visita-test'), visita));
    await denied('guardia no marca puntos a nombre de otro', () => setDoc(rref(guard, 'rondas_visitas', 'visita-mala'), { ...visita, id: 'visita-mala', guard_id: 'u-otro' }));
    await denied('un punto marcado no se puede cambiar', () => updateDoc(rref(guard, 'rondas_visitas', 'visita-test'), { distance_to_checkpoint: 1 }));
    await denied('un punto marcado no se puede borrar', () => deleteDoc(rref(sup, 'rondas_visitas', 'visita-test')));
    await allowed('guardia busca su visita reciente al punto', () => getDocs(query(rcol(guard, 'rondas_visitas'), where('guard_id', '==', 'u-pedro'), where('checkpoint_id', '==', 'cp1'))));
    await allowed('guardia termina la ronda', () => updateDoc(rref(guard, 'rondas_rondas', 'ronda-test'), { status: 'COMPLETED', score: 100, completed_at: sqlTs() }));
    await denied('guardia no pasa la ronda a otro guardia', () => updateDoc(rref(guard, 'rondas_rondas', 'ronda-test'), { guard_id: 'u-otro' }));
    await allowed('supervisor ve las visitas de la ruta por fecha', () => getDocs(query(rcol(sup, 'rondas_visitas'), where('route_id', '==', 'ruta-test'), where('arrived_at', '>=', '2020-01-01 00:00:00'))));
    await allowed('auditor ve las rondas', () => getDocs(rcol(auditor, 'rondas_rondas')));
    await denied('guardia no ve las rondas de todos', () => getDocs(rcol(guard, 'rondas_rondas')));
    await allowed('guardia hace check-out', () => updateDoc(rref(guard, 'rondas_turnos', 'turno-test'), { actual_end: sqlTs(), status: 'COMPLETED' }));
    await allowed('supervisor corrige el turno', () => updateDoc(rref(sup, 'rondas_turnos', 'turno-test'), { notes: 'Revisado' }));

    const posicion = { user_id: 'u-pedro', company_id: A, name: 'Pedro', role: 'GUARDIA', shift_id: 'turno-test', latitude: 14.5, longitude: -90.4, battery_level: 100, timestamp: sqlTs() };
    await allowed('guardia publica su posicion', () => setDoc(rref(guard, 'rondas_en_vivo', 'u-pedro'), posicion));
    await denied('guardia no publica la posicion de otro', () => setDoc(rref(guard, 'rondas_en_vivo', 'u-otro'), { ...posicion, user_id: 'u-otro' }));
    await allowed('supervisor ve las posiciones en vivo', () => getDocs(rcol(sup, 'rondas_en_vivo')));
    await denied('vecino no ve las posiciones de los guardias', () => getDocs(rcol(ana, 'rondas_en_vivo')));
    await allowed('guardia guarda su historial de posiciones', () => setDoc(rref(guard, 'rondas_ubicaciones', 'ubi-test'), posicion));
    await denied('el historial de posiciones no se edita', () => updateDoc(rref(guard, 'rondas_ubicaciones', 'ubi-test'), { latitude: 0 }));
    await allowed('guardia borra su posicion al terminar el turno', () => deleteDoc(rref(guard, 'rondas_en_vivo', 'u-pedro')));

    const incidente = { id: 'inc-test', company_id: A, reported_by: 'u-pedro', reporter_name: 'Pedro', incident_type: 'ROBBERY', severity: 'HIGH', title: 'Prueba', description: '', photos: '[]', status: 'OPEN', created_at: sqlTs() };
    await allowed('guardia reporta un incidente', () => setDoc(rref(guard, 'rondas_incidentes', 'inc-test'), incidente));
    await denied('vecino no reporta incidentes de ronda', () => setDoc(rref(ana, 'rondas_incidentes', 'inc-malo'), { ...incidente, id: 'inc-malo', reported_by: 'u-ana' }));
    await denied('guardia no reporta a nombre de otro', () => setDoc(rref(guard, 'rondas_incidentes', 'inc-malo'), { ...incidente, id: 'inc-malo', reported_by: 'u-otro' }));
    await denied('guardia no resuelve incidentes', () => updateDoc(rref(guard, 'rondas_incidentes', 'inc-test'), { status: 'RESOLVED' }));
    await allowed('supervisor resuelve el incidente', () => updateDoc(rref(sup, 'rondas_incidentes', 'inc-test'), { status: 'RESOLVED', resolved_by: 'u-samuel', resolved_at: sqlTs() }));
    await allowed('la garita ve los incidentes', () => getDocs(rcol(guard, 'rondas_incidentes')));
    const foto = { id: 'foto-test', company_id: A, data: 'data:image/jpeg;base64,AAAA', kind: 'checkin', ref_id: 'turno-test', by: 'u-pedro', created_at: sqlTs() };
    await allowed('guardia sube una foto', () => setDoc(rref(guard, 'rondas_fotos', 'foto-test'), foto));
    await denied('foto demasiado grande es rechazada', () => setDoc(rref(guard, 'rondas_fotos', 'foto-grande'), { ...foto, id: 'foto-grande', data: 'x'.repeat(950000) }));
    await allowed('auditor ve la foto', () => getDoc(rref(auditor, 'rondas_fotos', 'foto-test')));
    await denied('vecino no ve fotos de rondas', () => getDoc(rref(ana, 'rondas_fotos', 'foto-test')));

    const alerta = { id: 'al-test', company_id: A, alert_type: 'INFO', category: 'CHECKPOINT_VISIT', title: 'Punto visitado: Punto 1', message: '', source_user_id: 'u-pedro', acknowledged: 0, acknowledged_by: null, acknowledged_at: null, created_at: sqlTs() };
    await allowed('guardia deja una alerta en el panel', () => setDoc(rref(guard, 'rondas_alertas', 'al-test'), alerta));
    await denied('guardia no deja alertas a nombre de otro', () => setDoc(rref(guard, 'rondas_alertas', 'al-mala'), { ...alerta, id: 'al-mala', source_user_id: 'u-otro' }));
    await denied('una alerta nueva no nace atendida', () => setDoc(rref(guard, 'rondas_alertas', 'al-mala'), { ...alerta, id: 'al-mala', acknowledged: 1 }));
    await denied('guardia no ve el panel de alertas', () => getDocs(rcol(guard, 'rondas_alertas')));
    await allowed('auditor ve las alertas del panel', () => getDocs(rcol(auditor, 'rondas_alertas')));
    await denied('auditor no atiende alertas del panel', () => updateDoc(rref(auditor, 'rondas_alertas', 'al-test'), { acknowledged: 1, acknowledged_by: 'u-sofia', acknowledged_at: sqlTs() }));
    await denied('supervisor no cambia el texto de la alerta', () => updateDoc(rref(sup, 'rondas_alertas', 'al-test'), { title: 'otro' }));
    await allowed('supervisor atiende la alerta', () => updateDoc(rref(sup, 'rondas_alertas', 'al-test'), { acknowledged: 1, acknowledged_by: 'u-samuel', acknowledged_at: sqlTs() }));
    await allowed('admin borra la alerta', () => deleteDoc(rref(admin, 'rondas_alertas', 'al-test')));

    const dron = { id: 'dron-test', company_id: A, name: 'Dron 1', model: 'X', status: 'ACTIVE', battery_level: 100, created_at: sqlTs() };
    await allowed('admin registra un dron de Rondin Air', () => setDoc(rref(admin, 'rondas_drones', 'dron-test'), dron));
    await denied('guardia no registra drones', () => setDoc(rref(guard, 'rondas_drones', 'dron-malo'), { ...dron, id: 'dron-malo' }));
    await allowed('supervisor despacha el dron', () => updateDoc(rref(sup, 'rondas_drones', 'dron-test'), { status: 'DISPATCHED' }));
    await allowed('auditor ve los drones', () => getDocs(rcol(auditor, 'rondas_drones')));

    // Guardias y supervisores: una sola persona en SISDEL (usuarios + codigos) con su expediente en rondas_personal
    await allowed('auditor ve el expediente de guardias', () => getDoc(rref(auditor, 'rondas_personal', 'u-pedro')));
    await denied('guardia no ve expedientes', () => getDoc(rref(guard, 'rondas_personal', 'u-pedro')));
    await allowed('supervisor asigna un guardia a su cargo', () => setDoc(rref(sup, 'rondas_personal', 'u-pedro'), { id: 'u-pedro', company_id: A, supervisor_id: 'u-samuel', updated_at: sqlTs() }, { merge: true }));
    await denied('el auditor no edita expedientes', () => setDoc(rref(auditor, 'rondas_personal', 'u-pedro'), { id: 'u-pedro', company_id: A, supervisor_id: null }, { merge: true }));
    const nuevoGuardia = (c, userId, code, role = 'policia') => {
        const b = writeBatch(c.db);
        b.set(doc(c.db, `codigos/${code}`), { condominioId: A, userId, role, createdAt: ts() });
        b.set(rref(c, 'usuarios', userId), { id: userId, condominioId: A, name: 'Guardia Nuevo', role, casa: '', phone: '', email: '', paymentStatus: null, morosoSince: null, active: true, createdAt: ts() });
        return b.commit();
    };
    await allowed('supervisor registra un guardia con su codigo', () => nuevoGuardia(sup, 'u-guardia-nuevo', 'VGTEST1'));
    await denied('supervisor no registra administradores', () => nuevoGuardia(sup, 'u-admin-falso', 'VGTEST2', 'admin'));
    await denied('supervisor no crea un codigo para un usuario que ya existe', () => setDoc(doc(sup.db, 'codigos/VGTEST3'), { condominioId: A, userId: 'u-fernando', role: 'policia', createdAt: ts() }));
    await denied('supervisor no crea un codigo extra para otro guardia', () => setDoc(doc(sup.db, 'codigos/VGTEST4'), { condominioId: A, userId: 'u-pedro', role: 'policia', createdAt: ts() }));
    await allowed('supervisor ve los codigos de los guardias', () => getDocs(query(collection(sup.db, 'codigos'), where('condominioId', '==', A), where('role', '==', 'policia'))));
    await denied('supervisor no ve los codigos de los vecinos', () => getDocs(query(collection(sup.db, 'codigos'), where('condominioId', '==', A))));
    {
        const nuevo = await loginAs('VGTEST1');
        equal('el guardia nuevo entra con su codigo a la garita', [nuevo.login.success, nuevo.login.role], [true, 'policia']);
    }

    console.log('\nAlertas de panico');
    const maria = await loginAs('VM102');
    const panico = (id, extra = {}) => ({ id, condominioId: A, source: 'vecino', userId: 'u-ana', userName: 'Ana García', casa: 'Casa 12', phone: '5555-5678', lat: 14.542, lng: -90.453, status: 'ACTIVE', createdAt: ts(), ...extra });
    await allowed('vecino activa el boton de panico', () => setDoc(rref(ana, 'alertas_panico', 'pan-1'), panico('pan-1')));
    await denied('vecino no activa alertas a nombre de otro', () => setDoc(rref(ana, 'alertas_panico', 'pan-x'), panico('pan-x', { userId: 'u-maria' })));
    await denied('vecino no se hace pasar por guardia', () => setDoc(rref(ana, 'alertas_panico', 'pan-x'), panico('pan-x', { source: 'guardia' })));
    await allowed('la garita ve las alertas sin resolver', () => getDocs(query(rcol(guard, 'alertas_panico'), where('status', 'in', ['ACTIVE', 'ATTENDED']))));
    await allowed('el vecino ve su alerta', () => getDoc(rref(ana, 'alertas_panico', 'pan-1')));
    await denied('otro vecino no ve la alerta', () => getDoc(rref(maria, 'alertas_panico', 'pan-1')));
    await denied('un vecino no ve las alertas de todos', () => getDocs(rcol(ana, 'alertas_panico')));
    await waitFor('la alerta avisa por WhatsApp a central, personal y familiares (simulado)', async () => {
        const w = (await getDoc(rref(admin, 'alertas_panico', 'pan-1'))).data().whatsapp;
        if (!w) return false;
        const names = w.recipients.map((r) => r.nombre);
        return w.sent === true && names[0] === 'Central SISDEL' && names.includes('Samuel Ortiz') && names.includes('Luis García') && names.includes('Marta García');
    });
    await allowed('el guardia atiende la alerta', () => updateDoc(rref(guard, 'alertas_panico', 'pan-1'), { status: 'ATTENDED', attendedBy: 'u-pedro', attendedByName: 'Pedro', attendedAt: ts() }));
    await denied('el guardia no cambia los datos de la alerta', () => updateDoc(rref(guard, 'alertas_panico', 'pan-1'), { userName: 'Otro' }));
    await denied('el vecino no marca su alerta como resuelta', () => updateDoc(rref(ana, 'alertas_panico', 'pan-1'), { status: 'RESOLVED' }));
    await allowed('el supervisor resuelve la alerta', () => updateDoc(rref(sup, 'alertas_panico', 'pan-1'), { status: 'RESOLVED', resolvedBy: 'u-samuel', resolvedByName: 'Samuel', resolvedAt: ts(), notes: 'Falsa alarma' }));
    await allowed('vecino activa otra alerta', () => setDoc(rref(ana, 'alertas_panico', 'pan-2'), panico('pan-2')));
    await allowed('el vecino cancela su alerta activa', () => updateDoc(rref(ana, 'alertas_panico', 'pan-2'), { status: 'CANCELLED', cancelledAt: ts() }));
    await denied('una alerta no se borra', () => deleteDoc(rref(admin, 'alertas_panico', 'pan-2')));
    await allowed('el guardia activa su boton de panico', () => setDoc(rref(guard, 'alertas_panico', 'pan-g'), { ...panico('pan-g'), source: 'guardia', userId: 'u-pedro', userName: 'Pedro Ramírez' }));
    await denied('una alerta con coordenadas que no son numeros es rechazada (se pintan en pantalla)', () => setDoc(rref(ana, 'alertas_panico', 'pan-x'), panico('pan-x', { lat: '14.5" onclick="x' })));
    await denied('una alerta con nombre que no es texto es rechazada', () => setDoc(rref(ana, 'alertas_panico', 'pan-y'), panico('pan-y', { userName: { html: 'x' } })));
    await allowed('una alerta sin GPS (lat nulo) se acepta', () => setDoc(rref(ana, 'alertas_panico', 'pan-z'), panico('pan-z', { lat: null, lng: null })));
    await denied('el auditor no atiende alertas', () => updateDoc(rref(auditor, 'alertas_panico', 'pan-g'), { status: 'ATTENDED', attendedBy: 'u-sofia' }));
    await allowed('el auditor ve las alertas', () => getDocs(rcol(auditor, 'alertas_panico')));

    // Simulacro (prueba del boton, 2026-11-23): solo la central, la garita y el propio vecino; nunca el personal ni los familiares.
    // Con un tope por dia de Guatemala: el dia se toma de createdAt, uno distinto en cada corrida (el contador no se borra al sembrar)
    {
        const drillDay = new Date(Date.UTC(2031, 0, 1) + (Date.now() % 3000) * 86400000).toISOString().slice(0, 10);
        const drillAt = (n) => `${drillDay}T18:0${n}:00.000Z`;
        await allowed('el vecino hace un simulacro del boton', () => setDoc(rref(ana, 'alertas_panico', 'pan-s1'), panico('pan-s1', { simulacro: true, createdAt: drillAt(1) })));
        await waitFor('el simulacro solo avisa a la central y al propio vecino (ni personal ni familiares)', async () => {
            const w = (await getDoc(rref(admin, 'alertas_panico', 'pan-s1'))).data().whatsapp;
            if (!w) return false;
            const names = w.recipients.map((r) => r.nombre);
            return w.simulacro === true && w.sent === true && names.includes('Central SISDEL') && names.includes('Ana García')
                && !names.includes('Samuel Ortiz') && !names.includes('Luis García') && !names.includes('Marta García');
        });
        await allowed('un segundo simulacro el mismo dia', () => setDoc(rref(ana, 'alertas_panico', 'pan-s2'), panico('pan-s2', { simulacro: true, createdAt: drillAt(2) })));
        await waitFor('el segundo tambien sale por WhatsApp', async () => { const w = (await getDoc(rref(admin, 'alertas_panico', 'pan-s2'))).data().whatsapp; return !!w && w.sent === true; });
        await allowed('un tercer simulacro el mismo dia se guarda', () => setDoc(rref(ana, 'alertas_panico', 'pan-s3'), panico('pan-s3', { simulacro: true, createdAt: drillAt(3) })));
        await waitFor('el tercero del mismo vecino ya no sale por WhatsApp (tope de 2 por dia) y dice por que', async () => {
            const w = (await getDoc(rref(admin, 'alertas_panico', 'pan-s3'))).data().whatsapp;
            return !!w && w.sent === false && w.simulacro === true && /Hoy ya hizo 2 simulacros/.test(w.reason) && !w.recipients;
        });
        await allowed('el vecino ve como salio su simulacro', () => getDoc(rref(ana, 'alertas_panico', 'pan-s3')));
        await denied('nadie lee ni escribe el contador de simulacros desde el navegador', () => getDoc(rref(admin, 'panico_simulacros', drillDay)));
        await allowed('el vecino termina su simulacro', () => updateDoc(rref(ana, 'alertas_panico', 'pan-s1'), { status: 'CANCELLED', cancelledAt: ts() }));
        // Respuesta del encargado de la Central a la prueba "todo sin novedad" (2026-12-18): centralReply { kind, at, byId, byName }
        // solo en una prueba, solo de quien atiende alertas y a su nombre; el vecino nunca la escribe
        const reply = (kind, extra = {}) => ({ kind, at: ts(), byId: 'u-pedro', byName: 'Pedro', ...extra });
        await allowed('el vecino envia otra prueba para que la Central la responda', () => setDoc(rref(ana, 'alertas_panico', 'pan-s9'), panico('pan-s9', { simulacro: true, createdAt: drillAt(4) })));
        await denied('el vecino no se responde a si mismo la prueba', () => updateDoc(rref(ana, 'alertas_panico', 'pan-s9'), { centralReply: reply('recibida', { byId: 'u-ana' }) }));
        await denied('el auditor no responde la prueba', () => updateDoc(rref(auditor, 'alertas_panico', 'pan-s9'), { status: 'ATTENDED', attendedBy: 'u-sofia', centralReply: reply('recibida', { byId: 'u-sofia' }) }));
        await denied('una respuesta con un tipo que no existe se rechaza', () => updateDoc(rref(guard, 'alertas_panico', 'pan-s9'), { status: 'ATTENDED', attendedBy: 'u-pedro', attendedByName: 'Pedro', attendedAt: ts(), centralReply: reply('todo_bien') }));
        await denied('la respuesta a nombre de otra persona se rechaza', () => updateDoc(rref(guard, 'alertas_panico', 'pan-s9'), { status: 'ATTENDED', attendedBy: 'u-pedro', attendedByName: 'Pedro', attendedAt: ts(), centralReply: reply('recibida', { byId: 'u-samuel' }) }));
        await denied('la respuesta con campos de mas se rechaza', () => updateDoc(rref(guard, 'alertas_panico', 'pan-s9'), { status: 'ATTENDED', attendedBy: 'u-pedro', attendedByName: 'Pedro', attendedAt: ts(), centralReply: reply('recibida', { extra: 'x' }) }));
        await denied('la respuesta que no es un mapa se rechaza', () => updateDoc(rref(guard, 'alertas_panico', 'pan-s9'), { status: 'ATTENDED', attendedBy: 'u-pedro', attendedByName: 'Pedro', attendedAt: ts(), centralReply: 'recibida' }));
        await denied('un nombre de mas de 80 letras se rechaza', () => updateDoc(rref(guard, 'alertas_panico', 'pan-s9'), { status: 'ATTENDED', attendedBy: 'u-pedro', attendedByName: 'Pedro', attendedAt: ts(), centralReply: reply('recibida', { byName: 'x'.repeat(81) }) }));
        await allowed('el guardia responde la prueba (la recibe y confirma que llego bien)', () => updateDoc(rref(guard, 'alertas_panico', 'pan-s9'), { status: 'ATTENDED', attendedBy: 'u-pedro', attendedByName: 'Pedro', attendedAt: ts(), centralReply: reply('recibida') }));
        await allowed('el guardia cambia su respuesta a "no llegaron las coordenadas" (una prueba ya recibida)', () => updateDoc(rref(guard, 'alertas_panico', 'pan-s9'), { centralReply: reply('sin_coordenadas') }));
        await allowed('el vecino lee la respuesta a su prueba', async () => {
            const r = (await getDoc(rref(ana, 'alertas_panico', 'pan-s9'))).data().centralReply;
            if (!r || r.kind !== 'sin_coordenadas' || r.byId !== 'u-pedro') throw new Error('la respuesta no esta: ' + JSON.stringify(r));
        });
        await denied('la respuesta no cambia otros datos de la alerta a la vez', () => updateDoc(rref(guard, 'alertas_panico', 'pan-s9'), { centralReply: reply('recibida'), userName: 'Otro' }));
        await denied('una alerta de verdad (no es prueba) no lleva respuesta de la Central', () => updateDoc(rref(guard, 'alertas_panico', 'pan-z'), { status: 'ATTENDED', attendedBy: 'u-pedro', attendedByName: 'Pedro', attendedAt: ts(), centralReply: reply('recibida') }));
    }

    // Avisos de la casa (2026-11-24): un telefono de la casa de Ana con el boton de panico y los avisos activados recibe el aviso al
    // celular cuando Ana envia una alerta de verdad (simulado en el emulador: _push_simulados); un simulacro no lo avisa
    {
        const owner = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };
        const devUrl = `http://${EMULATOR.firestore}/v1/projects/${PROJECT_ID}/databases/(default)/documents/condominios/${A}/panico_dispositivos/dev-casa-ana`;
        const put = await fetch(devUrl, { method: 'PATCH', headers: owner, body: JSON.stringify({ fields: {
            userId: { stringValue: 'u-ana' }, condominioId: { stringValue: A }, codeHash: { stringValue: sha256('VA101') }, createdAt: { stringValue: ts() },
            push: { mapValue: { fields: { endpoint: { stringValue: 'https://push.example.com/prueba-sisdel-casa-ana' }, keys: { mapValue: { fields: { p256dh: { stringValue: 'B'.repeat(87) }, auth: { stringValue: 'a'.repeat(22) } } } } } } }
        } }) });
        equal('un telefono de la casa con los avisos activados (solo el servidor lo escribe)', put.status, 200);
        await allowed('Ana envia una alerta de verdad', () => setDoc(rref(ana, 'alertas_panico', 'pan-casa'), panico('pan-casa')));
        await waitFor('al telefono de la casa le llega el aviso al celular y queda anotado en la alerta', async () => {
            const p = (await getDoc(rref(admin, 'alertas_panico', 'pan-casa'))).data().push;
            return !!p && p.sent === 1 && p.failed === 0;
        });
        await allowed('Ana hace un simulacro', () => setDoc(rref(ana, 'alertas_panico', 'pan-casa-s'), panico('pan-casa-s', { simulacro: true })));
        await waitFor('el simulacro no avisa a la casa (solo WhatsApp de prueba)', async () => {
            const d = (await getDoc(rref(admin, 'alertas_panico', 'pan-casa-s'))).data();
            return !!d.whatsapp && !d.push;
        });
        await denied('el audio de una alerta no se lee desde el navegador (solo panicAudio)', () => getDoc(doc(admin.db, `condominios/${A}/alertas_panico/pan-casa/audio/llamada`)));
    }

    // ───────── Configuracion > Boton de panico (admin.html): telefonos de la garita y la PNC y los textos del aviso ─────────
    console.log('\nConfiguracion del boton de panico');
    {
        const cfgRef = (c, id = 'general') => rref(c, 'panico_config', id);
        const by = (c) => ({ id: c.auth.currentUser.uid, name: 'Prueba' });
        const cfg = (c, extra = {}) => ({
            phones: [{ kind: 'garita', name: 'Garita principal', phone: '50244440001' }, { kind: 'pnc', name: 'PNC Villa Nueva', phone: '50244440002' }],
            notifyStaff: false, staffTitle: 'EMERGENCIA EN VILLA', staffNote: 'Diríjase al lote.', familyNote: 'Ya avisamos a la garita.', signature: 'Garita',
            updatedAt: new Date().toISOString(), updatedBy: by(c), ...extra
        });
        await denied('boton de panico: la garita no lee la configuracion', () => getDoc(cfgRef(guard)));
        await denied('boton de panico: un vecino no la lee', () => getDoc(cfgRef(ana)));
        await denied('boton de panico: el supervisor no la cambia', () => setDoc(cfgRef(sup), cfg(sup)));
        await denied('boton de panico: el auditor no la cambia', () => setDoc(cfgRef(auditor), cfg(auditor)));
        await denied('boton de panico: no se guarda a nombre de otro', () => setDoc(cfgRef(admin), cfg(admin, { updatedBy: { id: 'u-otro', name: 'Otro' } })));
        await denied('boton de panico: no admite campos de mas', () => setDoc(cfgRef(admin), cfg(admin, { central: '50299999999' })));
        await denied('boton de panico: no mas de 10 telefonos', () => setDoc(cfgRef(admin), cfg(admin, { phones: Array.from({ length: 11 }, (_, i) => ({ kind: 'otro', name: 'T' + i, phone: '5024444' + String(1000 + i) })) })));
        await denied('boton de panico: textos con su largo', () => setDoc(cfgRef(admin), cfg(admin, { staffNote: 'x'.repeat(601) })));
        await denied('boton de panico: un solo documento (general)', () => setDoc(cfgRef(admin, 'otro'), cfg(admin)));
        await allowed('boton de panico: el administrador guarda los telefonos y los textos', () => setDoc(cfgRef(admin), cfg(admin)));
        await allowed('boton de panico: el administrador la lee', () => getDoc(cfgRef(admin)));
        await denied('boton de panico: no se borra', () => deleteDoc(cfgRef(admin)));
        await denied('boton de panico: la entrega general de claves sigue sin leerse desde el navegador', () => getDoc(cfgRef(admin, 'entregas')));
        await allowed('boton de panico: vecino activa una alerta con la configuracion', () => setDoc(rref(ana, 'alertas_panico', 'pan-cfg'), panico('pan-cfg')));
        await waitFor('boton de panico: la alerta avisa a la garita y la PNC configuradas y, sin el personal, a la central y los familiares', async () => {
            const w = ((await getDoc(rref(admin, 'alertas_panico', 'pan-cfg'))).data() || {}).whatsapp;
            if (!w) return false;
            const names = w.recipients.map((r) => r.nombre);
            return w.sent === true && JSON.stringify(names.slice(0, 3)) === JSON.stringify(['Central SISDEL', 'Garita principal', 'PNC Villa Nueva'])
                && names.includes('Luis García') && !names.includes('Samuel Ortiz');
        });
        const testCall = (c) => httpsCallable(c.functions, 'testPanicNotice')({}).then((r) => r.data);
        const testErr = async (c) => { try { await testCall(c); return 'sin error'; } catch (e) { return String(e.code || e.message).replace(/^functions\//, ''); } };
        equal('boton de panico: la prueba la pide solo quien configura (ni un vecino ni el supervisor)', [await testErr(ana), await testErr(sup)], ['permission-denied', 'permission-denied']);
        const test = await testCall(admin);
        equal('boton de panico: la prueba va solo a los telefonos guardados (simulado)', test.results.map((r) => [r.name, r.phoneTail, r.sent]), [['Garita principal', '0001', true], ['PNC Villa Nueva', '0002', true]]);
        await waitFor('boton de panico: el cambio queda en la bitacora con quien lo hizo', async () => {
            const snap = await getDocs(query(rcol(admin, 'bitacora'), where('collection', '==', 'panico_config')));
            return snap.docs.some((d) => d.data().docId === 'general' && d.data().action === 'crear');
        });
        await allowed('boton de panico: vuelve a avisar al personal', () => setDoc(cfgRef(admin), cfg(admin, { notifyStaff: true })));
    }

    // ───────── QR de panico por vecino: panico.html llama a las funciones con fetch, sin sesion (ver test-panico-qr.mjs) ─────────
    console.log('\nQR de panico');
    const qrCall = async (name, data) => {
        const res = await fetch(`http://${EMULATOR.functions[0]}:${EMULATOR.functions[1]}/${PROJECT_ID}/us-central1/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data }) });
        const body = await res.json();
        if (body.error) throw new Error(body.error.message);
        return body.result;
    };
    equal('QR: un extrano con el QR de Ana y el codigo de Maria no vincula su telefono', (await qrCall('linkPanicDevice', { c: A, v: 'u-ana', code: 'VM102' })).ok, false);
    const qrLink = await qrCall('linkPanicDevice', { c: A, v: 'u-ana', code: 'va101' });
    equal('QR: Ana vincula su telefono con su codigo, sin iniciar sesion', [qrLink.ok, qrLink.name, qrLink.casa, typeof qrLink.secret], [true, 'Ana García', 'Casa 12', 'string']);
    const qrAlert = await qrCall('panicDevice', { action: 'alert', c: A, v: 'u-ana', secret: qrLink.secret, lat: 14.6, lng: -90.5, accuracy: 9 });
    equal('QR: el telefono vinculado envia la alerta con su ubicacion', [qrAlert.ok, qrAlert.alert.status, qrAlert.alert.hasLocation], [true, 'ACTIVE', true]);
    await waitFor('QR: la alerta del QR avisa por WhatsApp como la del portal (central, personal y familiares del vecino)', async () => {
        const d = (await getDoc(rref(admin, 'alertas_panico', qrAlert.alert.id))).data();
        return !!d && d.via === 'qr' && d.source === 'vecino' && d.userId === 'u-ana' && !!d.whatsapp && d.whatsapp.sent === true && d.whatsapp.recipients.some((x) => x.nombre === 'Luis García');
    });
    await allowed('QR: la garita ve la alerta del QR', () => getDoc(rref(guard, 'alertas_panico', qrAlert.alert.id)));
    await allowed('QR: el vecino la ve en su portal', () => getDoc(rref(ana, 'alertas_panico', qrAlert.alert.id)));
    await denied('QR: nadie lee los telefonos vinculados desde el navegador (ni el administrador)', () => getDocs(rcol(admin, 'panico_dispositivos')));
    await denied('QR: ni el propio vecino', () => getDocs(rcol(ana, 'panico_dispositivos')));
    await denied('QR: ni los escribe', () => setDoc(rref(ana, 'panico_dispositivos', 'x'), { userId: 'u-ana', codeHash: 'x' }));
    equal('QR: cancela su alerta desde el telefono', (await qrCall('panicDevice', { action: 'cancel', c: A, v: 'u-ana', secret: qrLink.secret, alertId: qrAlert.alert.id })).alert.status, 'CANCELLED');
    equal('QR: desvincular el telefono', (await qrCall('panicDevice', { action: 'unlink', c: A, v: 'u-ana', secret: qrLink.secret })).ok, true);
    equal('QR: desvinculado ya no envia alertas', (await qrCall('panicDevice', { action: 'alert', c: A, v: 'u-ana', secret: qrLink.secret })).relink, true);
    // ───────── Ingreso facil: entrar con el Face ID o la huella del telefono, o con el ingreso recordado (ver test-ingreso-facil.mjs) ─────────
    console.log('\nIngreso facil (Face ID, huella o ingreso recordado)');
    {
        const easy = (c, data) => httpsCallable(c.functions, 'easyLogin')(data).then((r) => r.data);
        const easyErr = async (p) => { try { await p; return 'sin error'; } catch (e) { return String(e.code || e.message).replace(/^functions\//, ''); } };
        const PAGE = 'http://localhost:5050'; // la pagina de los emuladores (la llave queda atada a "localhost")
        // Un telefono de mentira que firma como el Face ID de uno de verdad (telefono-falso.mjs)
        const phone = createPhone({ origin: PAGE, rpId: 'localhost' });
        equal('facil: sin sesion no se activa nada', [await easyErr(easy(nobody, { action: 'options', origin: PAGE })), await easyErr(easy(nobody, { action: 'remember' }))], ['unauthenticated', 'unauthenticated']);
        const options = await easy(ana, { action: 'options', origin: PAGE });
        equal('facil: al vecino, recien entrado con su clave, se le ofrecen el Face ID y recordar', [options.ok, options.biometria, options.recordar, options.name, options.publicKey.rp.id, options.publicKey.authenticatorSelection.userVerification], [true, true, true, 'Ana García', 'localhost', 'required']);
        equal('facil: al guardia y al administrador tambien se les ofrece recordar (desde el 2026-12-18, sin Face ID)', [(await easy(guard, { action: 'options', origin: PAGE })).recordar, (await easy(admin, { action: 'options', origin: PAGE })).recordar], [true, true]);
        const registered = await easy(ana, { action: 'register', credential: phone.wire(await phone.create({ publicKey: phone.optionsFromServer(options.publicKey) })) });
        equal('facil: Ana activa el Face ID de su telefono', [registered.ok, registered.kind], [true, 'biometria']);
        const signNow = async () => phone.wire(await phone.get({ publicKey: phone.optionsFromServer((await easy(nobody, { action: 'challenge', origin: PAGE })).publicKey) }));
        const signed = await signNow();
        const entered = await easy(nobody, { action: 'enter', credential: signed });
        equal('facil: la proxima vez entra con el Face ID, sin clave: la misma sesion', [entered.success, entered.role, entered.redirect, entered.via, entered.session.userId, entered.session.condominioId, 'code' in entered.session], [true, 'vecino', 'vecino.html', 'biometria', 'u-ana', A, false]);
        const byFace = client();
        await signInWithCustomToken(byFace.auth, entered.token);
        await allowed('facil: con esa sesion lee su propia ficha', () => getDoc(rref(byFace, 'usuarios', 'u-ana')));
        await denied('facil: y nada que no le toque (los codigos)', () => getDocs(query(collection(byFace.db, 'codigos'), where('condominioId', '==', A))));
        equal('facil: la misma firma copiada no vuelve a entrar', (await easy(nobody, { action: 'enter', credential: signed })).success, false);
        const stranger = createPhone({ origin: PAGE, rpId: 'localhost' });
        await stranger.create({ publicKey: { challenge: Buffer.alloc(32), user: { id: Buffer.from(`${A}/u-admin`) } } });
        const strangerSigned = stranger.wire(await stranger.get({ publicKey: stranger.optionsFromServer((await easy(nobody, { action: 'challenge', origin: PAGE })).publicKey) }));
        equal('facil: un telefono que no se dio de alta no entra como el administrador', (await easy(nobody, { action: 'enter', credential: strangerSigned })).success, false);
        const evil = createPhone({ origin: 'https://garita.app.evil.com', rpId: 'localhost' });
        const evilOptions = await easy(ana, { action: 'options', origin: PAGE });
        equal('facil: un alta pedida desde otra pagina se rechaza', (await easy(ana, { action: 'register', credential: evil.wire(await evil.create({ publicKey: evil.optionsFromServer(evilOptions.publicKey) })) })).ok, false);
        const remembered = await easy(ana, { action: 'remember' });
        const byToken = await easy(nobody, { action: 'token', c: A, token: remembered.token });
        equal('facil: el vecino sin Face ID pide recordar su ingreso y entra con un toque', [remembered.ok, byToken.success, byToken.via, byToken.session.userId], [true, true, 'recordado', 'u-ana']);
        const guardRemembered = await easy(guard, { action: 'remember' });
        const guardByToken = await easy(nobody, { action: 'token', c: A, token: guardRemembered.token });
        equal('facil: el guardia tambien pide recordar su ingreso y entra con un toque', [guardRemembered.ok, guardByToken.success, guardByToken.via, guardByToken.session.role], [true, true, 'recordado', 'policia']);
        await easy(nobody, { action: 'forget', c: A, key: guardRemembered.token });
        equal('facil: una clave al azar inventada no entra', (await easy(nobody, { action: 'token', c: A, token: 'x'.repeat(43) })).success, false);
        await denied('facil: nadie lee los telefonos desde el navegador (ni el administrador)', () => getDocs(rcol(admin, 'ingreso_dispositivos')));
        await denied('facil: ni el propio vecino', () => getDocs(rcol(ana, 'ingreso_dispositivos')));
        await denied('facil: ni los escribe', () => setDoc(rref(ana, 'ingreso_dispositivos', 'x'), { userId: 'u-admin', kind: 'recordado', codeHash: 'x' }));
        equal('facil: quitarlo del telefono lo anula', [(await easy(nobody, { action: 'forget', c: A, key: remembered.token })).ok, (await easy(nobody, { action: 'token', c: A, token: remembered.token })).gone], [true, true]);
        equal('facil: y quitar el Face ID tambien', [(await easy(nobody, { action: 'forget', c: A, key: phone.state.lastCreated })).ok, (await easy(nobody, { action: 'enter', credential: await signNow() })).gone], [true, true]);
        await deleteApp(byFace.app);
    }
    // Entregar la clave con el QR: la oficina la activa (con su sesion y "Ver y cambiar codigos") y el vecino la ve una sola vez
    const delivery = (c, data) => httpsCallable(c.functions, 'panicCodeDelivery')(data).then((r) => r.data);
    const callErr = async (p) => { try { await p; return 'sin error'; } catch (e) { return String(e.code || e.message).replace(/^functions\//, ''); } };
    equal('QR clave: un vecino o la garita no activan entregas (no ven las claves)', [await callErr(delivery(ana, { action: 'arm', residentId: 'u-maria' })), await callErr(delivery(guard, { action: 'arm', residentId: 'u-maria' }))], ['permission-denied', 'permission-denied']);
    equal('QR clave: sin activarla, el QR no la muestra', [(await qrCall('panicCodeReveal', { action: 'peek', c: A, v: 'u-maria' })).available, (await qrCall('panicCodeReveal', { action: 'claim', c: A, v: 'u-maria' })).ok], [false, false]);
    const armedEmu = await delivery(admin, { action: 'arm', residentId: 'u-maria' });
    equal('QR clave: el administrador activa la entrega de Maria por 24 horas', [armedEmu.ok, armedEmu.status], [true, 'armed']);
    // Dos telefonos tocan "Ver mi clave" al mismo tiempo: la transaccion deja verla a UNO
    const both = await Promise.all([qrCall('panicCodeReveal', { action: 'claim', c: A, v: 'u-maria' }), qrCall('panicCodeReveal', { action: 'claim', c: A, v: 'u-maria' })]);
    const winners = both.filter((x) => x.ok);
    equal('QR clave: dos telefonos al mismo tiempo: solo uno ve la clave (la de Maria) y el otro sabe que ya se entrego', [winners.length, winners[0] && winners[0].code, both.filter((x) => !x.ok && x.delivered).length], [1, 'VM102', 1]);
    equal('QR clave: el que la vio quedo vinculado y ya puede mandar alertas', (await qrCall('panicDevice', { action: 'check', c: A, v: 'u-maria', secret: winners[0] && winners[0].secret })).ok, true);
    equal('QR clave: la oficina ve que se entrego', (await delivery(admin, { action: 'status', residentId: 'u-maria' })).status, 'delivered');
    await denied('QR clave: nadie lee las entregas desde el navegador (ni el administrador)', () => getDoc(rref(admin, 'panico_entregas', 'u-maria')));
    await denied('QR clave: ni las escribe', () => setDoc(rref(admin, 'panico_entregas', 'u-ana'), { status: 'armed', armedUntil: '2999-01-01T00:00:00.000Z' }));
    await qrCall('panicDevice', { action: 'unlink', c: A, v: 'u-maria', secret: winners[0] && winners[0].secret });
    // Entrega GENERAL (el interruptor de Reportes > QR de panico): activada, el QR de quien nunca la recibio la muestra una vez
    equal('QR general: un vecino no la activa', await callErr(delivery(ana, { action: 'generalOn' })), 'permission-denied');
    equal('QR general: desactivada, el QR de Ana no ofrece la clave', (await qrCall('panicCodeReveal', { action: 'peek', c: A, v: 'u-ana' })).available, false);
    const gOn = await delivery(admin, { action: 'generalOn', days: 1 });
    equal('QR general: el administrador la activa para todos por un dia', [gOn.ok, gOn.active, gOn.scope], [true, true, 'todos']);
    equal('QR general: el QR de Ana la ofrece; el de Maria no (ya la recibio)', [(await qrCall('panicCodeReveal', { action: 'peek', c: A, v: 'u-ana' })).available, (await qrCall('panicCodeReveal', { action: 'peek', c: A, v: 'u-maria' })).available], [true, false]);
    const gAna = await qrCall('panicCodeReveal', { action: 'claim', c: A, v: 'u-ana' });
    equal('QR general: Ana ve su clave una vez y la oficina la ve contada', [gAna.ok, gAna.code, (await delivery(admin, { action: 'generalStatus' })).delivered, (await qrCall('panicCodeReveal', { action: 'claim', c: A, v: 'u-ana' })).ok], [true, 'VA101', 1, false]);
    const gOff = await delivery(admin, { action: 'generalOff' });
    equal('QR general: desactivada', [gOff.ok, gOff.active], [true, false]);
    await denied('QR general: nadie lee la entrega general desde el navegador', () => getDoc(rref(admin, 'panico_config', 'entregas')));
    await qrCall('panicDevice', { action: 'unlink', c: A, v: 'u-ana', secret: gAna.secret });

    await allowed('vecino guarda sus contactos de emergencia', () => setDoc(rref(ana, 'emergencia', 'u-ana'), { userId: 'u-ana', condominioId: A, contacts: [{ name: 'Luis', phone: '5555-1111' }], updatedAt: ts() }));
    await denied('vecino no edita contactos de otro', () => setDoc(rref(ana, 'emergencia', 'u-maria'), { userId: 'u-maria', condominioId: A, contacts: [], updatedAt: ts() }));
    await denied('no se aceptan mas de 5 contactos', () => setDoc(rref(ana, 'emergencia', 'u-ana'), { userId: 'u-ana', condominioId: A, contacts: Array.from({ length: 6 }, () => ({ name: 'x', phone: '1' })), updatedAt: ts() }));
    await allowed('la garita ve los contactos de emergencia', () => getDoc(rref(guard, 'emergencia', 'u-ana')));
    await denied('otro vecino no ve los contactos', () => getDoc(rref(maria, 'emergencia', 'u-ana')));

    // ───────── Privilegios por usuario (el administrador del condominio los asigna) ─────────
    console.log('\nPrivilegios por usuario');
    const mkUser = (id, name, role, extra = {}) => ({
        id, condominioId: A, name, role, casa: '', phone: '5555-0000', email: '', paymentStatus: role === 'vecino' ? 'al_dia' : null,
        morosoSince: null, active: true, createdAt: ts(), ...extra
    });
    const uref = (c, id) => rref(c, 'usuarios', id);
    // Usuario y codigo en la misma escritura, como hace SISDEL.createUser
    const createUserAs = (c, user, code) => {
        const batch = writeBatch(c.db);
        batch.set(doc(c.db, `codigos/${code}`), { condominioId: A, userId: user.id, role: user.role, createdAt: ts() });
        batch.set(uref(c, user.id), user);
        return batch.commit();
    };
    // Privilegios (solo diferencias con el rol) de una plantilla del sistema
    const tpl = (id) => PRIV.TEMPLATES.find((t) => t.id === id);
    const overridesOf = (templateId, role) => PRIV.toOverrides(role || tpl(templateId).role, tpl(templateId).claves);
    const setPriv = (c, id, privilegios) => updateDoc(uref(c, id), { privilegios });

    // Operador sin privilegios: existe pero no entra a ningun panel
    await allowed('admin crea un operador sin privilegios', () => createUserAs(admin, mkUser('u-op0', 'Operador Vacio', 'operador'), 'PO000'));
    const op0 = await httpsCallable(nobody.functions, 'login')({ code: 'PO000' });
    equal('un operador sin privilegios no entra', [op0.data.success, op0.data.error], [false, 'Su usuario no tiene accesos asignados. Contacte al administrador.']);

    // Secretaria: plantilla del sistema
    await allowed('admin crea a la secretaria con su plantilla', () => createUserAs(admin, mkUser('u-sec', 'Secretaria', 'operador', { cargo: 'Secretaria', privilegios: overridesOf('sys-secretaria') }), 'PS001'));
    const sec = await loginAs('PS001');
    equal('la secretaria entra al panel de administracion', [sec.login.role, sec.login.redirect], ['operador', 'admin.html']);
    equal('el login entrega solo las diferencias con el rol', sec.login.session.privilegios, overridesOf('sys-secretaria'));
    equal('el login entrega el cargo', sec.login.session.cargo, 'Secretaria');
    await allowed('la secretaria lee su propia ficha', () => getDoc(uref(sec, 'u-sec')));
    await allowed('la secretaria lee los usuarios', () => getDocs(rcol(sec, 'usuarios')));
    await denied('la secretaria no lee codigos de acceso', () => getDocs(query(collection(sec.db, 'codigos'), where('condominioId', '==', A))));
    await allowed('la secretaria crea un vecino', () => createUserAs(sec, mkUser('u-v1', 'Vecino de la secretaria', 'vecino', { casa: 'Casa 77' }), 'PV001'));
    await denied('la secretaria no crea guardias (conocería su código y entraría como él)', () => createUserAs(sec, mkUser('u-g1', 'Guardia de la secretaria', 'policia'), 'PG001'));
    await denied('la secretaria no crea auditores', () => createUserAs(sec, mkUser('u-au1', 'Auditor de la secretaria', 'auditor'), 'PU001'));
    await denied('la secretaria no crea supervisores', () => createUserAs(sec, mkUser('u-su1', 'Supervisor de la secretaria', 'supervisor'), 'PU002'));
    await denied('la secretaria no crea administradores', () => createUserAs(sec, mkUser('u-adm-s', 'Admin falso', 'admin'), 'PA001'));
    await denied('la secretaria no crea operadores', () => createUserAs(sec, mkUser('u-op-s', 'Operador falso', 'operador'), 'PA002'));
    await denied('la secretaria no asigna privilegios al crear', () => createUserAs(sec, mkUser('u-v2', 'Vecino con poder', 'vecino', { privilegios: { 'finanzas.usar': true } }), 'PV002'));
    await allowed('la secretaria edita a un vecino', () => updateDoc(uref(sec, 'u-v1'), { phone: '5555-9999' }));
    // El nombre de un residente es privilegio de gerente (usuarios.vecinos_nombre): editar usuarios no alcanza
    await denied('la secretaria no cambia el nombre de un vecino (privilegio de gerente)', () => updateDoc(uref(sec, 'u-v1'), { name: 'Otro nombre' }));
    // Historial de nombres (2026-12-16): al cambiar el nombre, el servidor guarda el anterior; solo se lee, nadie lo escribe
    await allowed('historial de nombres: el administrador cambia el nombre del vecino (nuevo dueno)', () => updateDoc(uref(admin, 'u-v1'), { name: 'Nuevo Dueno del 77', updatedAt: ts() }));
    await waitFor('historial de nombres: el servidor guarda el nombre anterior con quien y cuando', async () => {
        const snap = await getDoc(rref(admin, 'historial_nombres', 'u-v1'));
        const names = snap.exists() ? (snap.data().names || []) : [];
        return names.some((x) => x.field === 'name' && x.name === 'Vecino de la secretaria' && x.newName === 'Nuevo Dueno del 77' && typeof x.byId === 'string' && typeof x.until === 'string' && x.until);   // en el emulador el evento no trae la sesion (byId vacio)
    });
    await allowed('historial de nombres: quien ve los usuarios lo lee', () => getDoc(rref(sec, 'historial_nombres', 'u-v1')));
    await denied('historial de nombres: el vecino no lo lee', () => getDoc(rref(ana, 'historial_nombres', 'u-v1')));
    await denied('historial de nombres: nadie lo escribe (ni el administrador)', () => setDoc(rref(admin, 'historial_nombres', 'u-v1'), { residentId: 'u-v1', names: [] }));
    await denied('historial de nombres: ni lo borra', () => deleteDoc(rref(admin, 'historial_nombres', 'u-v1')));
    await denied('la secretaria no edita a un administrador', () => updateDoc(uref(sec, 'u-fernando'), { phone: '5555-0000' }));
    await denied('la secretaria no elimina usuarios', () => deleteDoc(uref(sec, 'u-v1')));
    await denied('la secretaria no cambia privilegios de otros', () => setPriv(sec, 'u-v1', { 'finanzas.usar': true }));
    await denied('la secretaria no se cambia los suyos', () => setPriv(sec, 'u-sec', { ...overridesOf('sys-secretaria'), 'finanzas.usar': true }));
    await denied('la secretaria no cambia el rol de otro', () => updateDoc(uref(sec, 'u-v1'), { role: 'auditor' }));
    await denied('la secretaria no reemplaza el codigo de un usuario', () => setDoc(doc(sec.db, 'codigos/PX001'), { condominioId: A, userId: 'u-v1', role: 'vecino', createdAt: ts() }));
    await denied('la secretaria no apunta un codigo nuevo a un administrador', () => setDoc(doc(sec.db, 'codigos/PX002'), { condominioId: A, userId: 'u-fernando', role: 'vecino', createdAt: ts() }));
    await allowed('la secretaria envia un mensaje', () => setDoc(rref(sec, 'mensajes', 'msg-sec'), { id: 'msg-sec', condominioId: A, fromName: 'Secretaria', toRole: 'all', subject: 'Aviso', body: 'Reunion', read: false, createdAt: ts() }));
    await allowed('la secretaria lee todos los mensajes', () => getDocs(rcol(sec, 'mensajes')));
    await allowed('la secretaria ve las visitas', () => getDocs(rcol(sec, 'visitas')));
    await allowed('la secretaria crea una visita para un vecino', () => setDoc(rref(sec, 'visitas', 'vis-sec'), { id: 'vis-sec', condominioId: A, userId: 'u-ana', visitorName: 'Proveedor', visitorInfo: '', vehiclePlate: '', plateNorm: '', visitDate: localDate(0), visitTime: null, casa: 'Casa 12', qrCode: 'VISSEC', status: 'pending', visitType: null, endDate: null, enteredAt: null, createdAt: ts() }));
    await denied('la secretaria no ve el historial de la camara', () => getDocs(rcol(sec, 'camera_logs')));
    await denied('la secretaria no ve las finanzas', () => getDocs(rcol(sec, 'finanzas_movimientos')));
    await allowed('la secretaria ve la ficha de los vecinos (boton Editar de la ficha)', () => getDocs(rcol(sec, 'finanzas_residentes')));
    await denied('la secretaria no administra rondas', () => setDoc(rref(sec, 'rondas_rutas', 'ruta-sec'), { ...rutaTest, id: 'ruta-sec' }));
    await denied('la secretaria no atiende alertas de panico', () => updateDoc(rref(sec, 'alertas_panico', 'pan-g'), { status: 'ATTENDED', attendedBy: 'u-sec' }));
    await denied('la secretaria no usa la verificacion de garita', () => httpsCallable(sec.functions, 'verifyAccessCode')({ code: 'VA101' }));
    await denied('la secretaria no lee las plantillas de privilegios', () => getDocs(rcol(sec, 'plantillas_privilegios')));
    const vecino1 = await loginAs('PV001');
    equal('el vecino creado por la secretaria entra', [vecino1.login.success, vecino1.login.redirect], [true, 'vecino.html']);

    // Efecto inmediato: el administrador le quita un privilegio y la sesion abierta lo siente en la siguiente operacion
    await allowed('admin le quita a la secretaria enviar mensajes', () => setPriv(admin, 'u-sec', { ...overridesOf('sys-secretaria'), 'mensajes.enviar': false }));
    await denied('la secretaria ya no envia mensajes (sin volver a entrar)', () => setDoc(rref(sec, 'mensajes', 'msg-sec2'), { id: 'msg-sec2', condominioId: A, fromName: 'Secretaria', toRole: 'all', subject: 'Otro', body: 'x', read: false, createdAt: ts() }));
    await allowed('admin se lo devuelve', () => setPriv(admin, 'u-sec', overridesOf('sys-secretaria')));
    await allowed('la secretaria vuelve a enviar mensajes', () => setDoc(rref(sec, 'mensajes', 'msg-sec2'), { id: 'msg-sec2', condominioId: A, fromName: 'Secretaria', toRole: 'all', subject: 'Otro', body: 'x', read: false, createdAt: ts() }));
    await allowed('admin desactiva a la secretaria', () => updateDoc(uref(admin, 'u-sec'), { active: false }));
    await denied('la secretaria desactivada pierde todo al instante', () => getDoc(uref(sec, 'u-sec')));
    await allowed('admin la reactiva', () => updateDoc(uref(admin, 'u-sec'), { active: true }));

    // Contador: solo el Sistema Financiero
    await allowed('admin crea al contador', () => createUserAs(admin, mkUser('u-cont', 'Contador', 'operador', { privilegios: overridesOf('sys-contador') }), 'PC001'));
    const cont = await loginAs('PC001');
    equal('el contador entra directo al Sistema Financiero', cont.login.redirect, 'finanzas.html');
    await allowed('el contador lee las finanzas', () => getDocs(rcol(cont, 'finanzas_residentes')));
    // El mes que viene: la del mes en curso ya la genero el servidor (modo automatico) y escribirla seria editarla
    const contPeriod = periodMonthsAgo(-1);
    // Desde el 2026-12-08 la Cuota del mes es optIn: la plantilla Contador no la trae (hay que marcarsela)
    await denied('el contador no aplica la Cuota del mes sin que se la marquen', () => setDoc(rref(cont, 'finanzas_movimientos', `fee_u-ana_${contPeriod}`), { ...finTx, id: `fee_u-ana_${contPeriod}`, period: contPeriod, concept: 'Cuota de prueba del contador' }));
    await allowed('el contador escribe en las finanzas (registra un pago)', () => { const now = new Date().toISOString(); return setDoc(rref(cont, 'finanzas_movimientos', 'cont-in-1'), { id: 'cont-in-1', type: 'income', amount: 100, concept: 'Pago de prueba del contador', resiId: 'u-ana', date: now, created_at: now, updated_at: now }); });
    await allowed('el contador edita la configuracion financiera', () => setDoc(rref(cont, 'finanzas_config', 'oikos_settings'), { id: 'oikos_settings', currency: 'GTQ' }, { merge: true }));
    // Bancos solo para quien se le habilite (2026-12-02): el contador tiene todo Finanzas pero Bancos no, hasta que se le marque
    await denied('el contador no abre cuentas de banco sin que se le marque Bancos', () => setDoc(rref(cont, 'finanzas_bancos', 'banco-cont'), bankAcc('banco-cont', { created_by: cont.auth.currentUser.uid })));
    await denied('ni registra movimientos bancarios', () => setDoc(rref(cont, 'finanzas_bancos_movs', 'mov-cont'), bankMov('mov-cont', { created_by: cont.auth.currentUser.uid })));
    await allowed('admin le marca Bancos al contador', () => setPriv(admin, 'u-cont', { ...overridesOf('sys-contador'), 'finanzas.bancos_ver': true, 'finanzas.bancos_movimientos': true }));
    await allowed('con Bancos marcado, el contador registra un deposito', () => setDoc(rref(cont, 'finanzas_bancos_movs', 'mov-cont'), bankMov('mov-cont', { created_by: cont.auth.currentUser.uid })));
    await denied('pero no abre cuentas (eso es otro privilegio)', () => setDoc(rref(cont, 'finanzas_bancos', 'banco-cont'), bankAcc('banco-cont', { created_by: cont.auth.currentUser.uid })));
    await allowed('admin le quita Bancos', () => setPriv(admin, 'u-cont', overridesOf('sys-contador')));
    await denied('el contador no envia mensajes', () => setDoc(rref(cont, 'mensajes', 'msg-cont'), { id: 'msg-cont', condominioId: A, fromName: 'Contador', toRole: 'all', subject: 'x', body: 'x', read: false, createdAt: ts() }));
    await denied('el contador no elimina usuarios', () => deleteDoc(uref(cont, 'u-maria')));
    await denied('el contador no ve codigos', () => getDocs(query(collection(cont.db, 'codigos'), where('condominioId', '==', A))));
    await denied('el contador no ve el historial de la camara', () => getDocs(rcol(cont, 'camera_logs')));

    // Marbete general del propietario (2026-12-31): sin placas, para identificar al propietario en la garita. El id es el codigo (PRO + 9)
    const mbg = (code, extra = {}) => ({ code, condominioId: A, userId: 'u-ana', label: 'Ana Pérez', unit: 'A1', active: true, createdAt: ts(), createdById: admin.auth.currentUser.uid, createdByName: 'Admin', ...extra });
    await allowed('marbete general: el administrador lo genera (el id es el codigo)', () => setDoc(rref(admin, 'marbetes_generales', 'PROABCDEFGH2'), mbg('PROABCDEFGH2')));
    await denied('marbete general: un codigo que no tiene el formato no (con 0, O, 1, I o L, o mas corto)', () => setDoc(rref(admin, 'marbetes_generales', 'PRO0BCDEFGH2'), mbg('PRO0BCDEFGH2')));
    await denied('marbete general: el codigo del documento y el de adentro tienen que ser el mismo', () => setDoc(rref(admin, 'marbetes_generales', 'PROABCDEFGH3'), mbg('PROABCDEFGH4')));
    await denied('marbete general: no se crea a nombre de otro (createdById es quien escribe)', () => setDoc(rref(admin, 'marbetes_generales', 'PROABCDEFGH5'), mbg('PROABCDEFGH5', { createdById: 'u-ana' })));
    await denied('marbete general: ni con campos de mas', () => setDoc(rref(admin, 'marbetes_generales', 'PROABCDEFGH6'), mbg('PROABCDEFGH6', { paymentStatus: 'al_dia' })));
    await denied('marbete general: el contador (todo Finanzas) no lo genera sin que se le marque', () => setDoc(rref(cont, 'marbetes_generales', 'PROABCDEFGH7'), mbg('PROABCDEFGH7', { createdById: cont.auth.currentUser.uid })));
    await allowed('la garita (ver vehiculos) lo lee por su codigo', () => getDoc(rref(guard, 'marbetes_generales', 'PROABCDEFGH2')));
    await allowed('el propio vecino lee el suyo', () => getDoc(rref(ana, 'marbetes_generales', 'PROABCDEFGH2')));
    await denied('otro vecino no lo lee', () => getDoc(rref(maria, 'marbetes_generales', 'PROABCDEFGH2')));
    await allowed('admin le marca el marbete general al contador', () => setPriv(admin, 'u-cont', { ...overridesOf('sys-contador'), 'finanzas.marbete_general': true }));
    await allowed('con el privilegio marcado, el contador lo genera', () => setDoc(rref(cont, 'marbetes_generales', 'PROABCDEFGH7'), mbg('PROABCDEFGH7', { userId: 'u-maria', createdById: cont.auth.currentUser.uid, createdByName: 'Contador' })));
    await allowed('y corrige el nombre que sale (a mano)', () => updateDoc(rref(cont, 'marbetes_generales', 'PROABCDEFGH7'), { label: 'María López', labelManual: true, updatedAt: ts(), updatedById: cont.auth.currentUser.uid, updatedByName: 'Contador' }));
    await denied('pero no cambia de quien es (el residente)', () => updateDoc(rref(cont, 'marbetes_generales', 'PROABCDEFGH7'), { userId: 'u-ana', updatedAt: ts(), updatedById: cont.auth.currentUser.uid, updatedByName: 'Contador' }));
    await allowed('lo anula al generar otro (queda con active false)', () => updateDoc(rref(cont, 'marbetes_generales', 'PROABCDEFGH7'), { active: false, revokedAt: ts(), revokedById: cont.auth.currentUser.uid, revokedByName: 'Contador', replacedBy: 'PROABCDEFGH8', updatedAt: ts(), updatedById: cont.auth.currentUser.uid, updatedByName: 'Contador' }));
    await denied('uno anulado no vuelve a valer', () => updateDoc(rref(cont, 'marbetes_generales', 'PROABCDEFGH7'), { active: true, updatedAt: ts(), updatedById: cont.auth.currentUser.uid, updatedByName: 'Contador' }));
    await denied('nadie lo borra (ni el administrador)', () => deleteDoc(rref(admin, 'marbetes_generales', 'PROABCDEFGH2')));
    await allowed('admin le quita el marbete general al contador', () => setPriv(admin, 'u-cont', overridesOf('sys-contador')));
    await denied('sin el privilegio, el contador ya no corrige el nombre', () => updateDoc(rref(cont, 'marbetes_generales', 'PROABCDEFGH2'), { label: 'Otro', updatedAt: ts(), updatedById: cont.auth.currentUser.uid, updatedByName: 'Contador' }));

    // Garitero: solo la garita
    await allowed('admin crea al garitero', () => createUserAs(admin, mkUser('u-gar', 'Garitero', 'operador', { privilegios: overridesOf('sys-garitero') }), 'PT001'));
    const gar = await loginAs('PT001');
    equal('el garitero entra a la garita', gar.login.redirect, 'garita.html');
    equal('la garita valida codigos de vecino con privilegio garita.operar', (await httpsCallable(gar.functions, 'verifyAccessCode')({ code: 'VA101' })).data.user?.name, 'Ana García');
    equal('la garita no confirma el codigo de un administrador ni de un guardia (entraria con el)', [(await httpsCallable(gar.functions, 'verifyAccessCode')({ code: 'VF100' })).data.user, (await httpsCallable(gar.functions, 'verifyAccessCode')({ code: 'vp103' })).data.user], [null, null]);
    await allowed('el garitero lee los vehiculos', () => getDocs(rcol(gar, 'vehiculos')));
    await allowed('el garitero ve el historial de la camara', () => getDocs(rcol(gar, 'camera_logs')));
    await allowed('el garitero registra un ingreso', () => updateDoc(rref(gar, 'visitas', 'vis-sec'), { status: 'entered', enteredAt: ts() }));
    await allowed('el garitero registra en el historial', () => setDoc(rref(gar, 'camera_logs', 'log-gar'), { id: 'log-gar', condominioId: A, plate: 'RESIDENTE', status: 'Authorized', reason: '', createdAt: ts() }));
    await denied('el garitero no cambia otros datos de la visita', () => updateDoc(rref(gar, 'visitas', 'vis-sec'), { visitorName: 'Otro' }));
    await denied('el garitero no crea visitas', () => setDoc(rref(gar, 'visitas', 'vis-gar'), { id: 'vis-gar', condominioId: A, userId: 'u-ana', visitorName: 'x', visitDate: localDate(0), status: 'pending', createdAt: ts() }));
    await denied('el garitero no crea usuarios', () => createUserAs(gar, mkUser('u-v9', 'Nadie', 'vecino'), 'PV009'));
    await denied('el garitero no ve las finanzas', () => getDocs(rcol(gar, 'finanzas_residentes')));
    await denied('el garitero no lee todos los mensajes', () => getDocs(rcol(gar, 'mensajes')));
    await allowed('el garitero lee los mensajes que le tocan', () => getDocs(query(rcol(gar, 'mensajes'), where('toRole', 'in', ['all', 'operador']))));
    await allowed('un vecino activa una alerta para el garitero', () => setDoc(rref(ana, 'alertas_panico', 'pan-p'), panico('pan-p')));
    await allowed('el garitero ve las alertas de panico', () => getDocs(query(rcol(gar, 'alertas_panico'), where('status', 'in', ['ACTIVE', 'ATTENDED']))));
    await allowed('el garitero atiende la alerta', () => updateDoc(rref(gar, 'alertas_panico', 'pan-p'), { status: 'ATTENDED', attendedBy: 'u-gar', attendedByName: 'Garitero', attendedAt: ts() }));
    await denied('el garitero no administra rondas', () => setDoc(rref(gar, 'rondas_rutas', 'ruta-gar'), { ...rutaTest, id: 'ruta-gar' }));

    // Guardia RONDIN (pedido del usuario el 2026-11-30): un operador con la plantilla patrulla en RONDIN y tiene su boton de panico
    await allowed('admin crea al guardia RONDIN (operador con la plantilla)', () => createUserAs(admin, mkUser('u-grd', 'Guardia Rondin', 'operador', { privilegios: overridesOf('sys-guardia-rondin') }), 'PGR01'));
    const grd = await loginAs('PGR01');
    equal('el guardia RONDIN entra directo a Rondas', grd.login.redirect, 'rondin/');
    await allowed('el guardia RONDIN inicia su turno de patrulla', () => setDoc(rref(grd, 'rondas_turnos', 'turno-grd'), { id: 'turno-grd', company_id: A, guard_id: 'u-grd', status: 'ACTIVE', scheduled_start: sqlTs() }));
    await allowed('el guardia RONDIN presiona su boton de panico', () => setDoc(rref(grd, 'alertas_panico', 'pan-grd'), { ...panico('pan-grd'), source: 'guardia', userId: 'u-grd', userName: 'Guardia Rondin', casa: 'Ronda', phone: '' }));
    await denied('el guardia RONDIN no manda una alerta como si fuera un vecino', () => setDoc(rref(grd, 'alertas_panico', 'pan-grd2'), { ...panico('pan-grd2'), userId: 'u-grd', userName: 'Guardia Rondin' }));
    await allowed('el guardia RONDIN recibe las alertas de panico (la alarma de RONDIN)', () => getDocs(query(rcol(grd, 'alertas_panico'), where('status', 'in', ['ACTIVE', 'ATTENDED']))));
    await allowed('el guardia RONDIN marca atendida la alerta de un vecino', () => updateDoc(rref(grd, 'alertas_panico', 'pan-p'), { status: 'ATTENDED', attendedBy: 'u-grd', attendedByName: 'Guardia Rondin', attendedAt: ts() }));
    await denied('el guardia RONDIN no cierra alertas (eso lo hace la central)', () => updateDoc(rref(grd, 'alertas_panico', 'pan-p'), { status: 'RESOLVED', resolvedBy: 'u-grd', resolvedByName: 'Guardia Rondin', resolvedAt: ts(), notes: '' }));
    await denied('el guardia RONDIN no opera la garita', () => setDoc(rref(grd, 'camera_logs', 'log-grd'), { id: 'log-grd', condominioId: A, plate: 'RESIDENTE', status: 'Authorized', reason: '', createdAt: ts() }));
    await denied('el guardia RONDIN no administra rondas', () => setDoc(rref(grd, 'rondas_rutas', 'ruta-grd'), { ...rutaTest, id: 'ruta-grd' }));

    // Rondas: ver, administrar y patrullar son privilegios distintos
    await allowed('admin crea un operador que solo mira las rondas', () => createUserAs(admin, mkUser('u-rver', 'Mira rondas', 'operador', { privilegios: { 'rondas.ver': true } }), 'PR001'));
    await allowed('admin crea al jefe de seguridad', () => createUserAs(admin, mkUser('u-jefe', 'Jefe de seguridad', 'operador', { privilegios: overridesOf('sys-jefe-seguridad') }), 'PR002'));
    const rver = await loginAs('PR001');
    const jefe = await loginAs('PR002');
    equal('quien solo mira rondas entra a RONDIN', rver.login.redirect, 'rondin/');
    equal('el jefe de seguridad entra por la primera pagina que le toca (la garita)', jefe.login.redirect, 'garita.html');
    await allowed('quien solo mira lee las rutas', () => getDocs(rcol(rver, 'rondas_rutas')));
    await allowed('quien solo mira lee los turnos de todos', () => getDocs(rcol(rver, 'rondas_turnos')));
    await denied('quien solo mira no crea rutas', () => setDoc(rref(rver, 'rondas_rutas', 'ruta-rver'), { ...rutaTest, id: 'ruta-rver' }));
    await denied('quien solo mira no patrulla', () => setDoc(rref(rver, 'rondas_turnos', 'turno-rver'), { id: 'turno-rver', company_id: A, guard_id: 'u-rver', status: 'ACTIVE' }));
    await allowed('el jefe de seguridad crea una ruta', () => setDoc(rref(jefe, 'rondas_rutas', 'ruta-jefe'), { ...rutaTest, id: 'ruta-jefe', route_code: 'R-901' }));
    await allowed('el jefe de seguridad registra a un guardia', () => createUserAs(jefe, mkUser('u-g2', 'Guardia del jefe', 'policia'), 'PG002'));
    await allowed('el jefe de seguridad ve el codigo de sus guardias', () => getDoc(doc(jefe.db, 'codigos/PG002')));
    await denied('el jefe de seguridad no ve el codigo de un administrador', () => getDoc(doc(jefe.db, 'codigos/VF100')));
    await denied('el jefe de seguridad no registra vecinos', () => createUserAs(jefe, mkUser('u-v3', 'Vecino', 'vecino'), 'PV003'));
    await denied('el jefe de seguridad no crea auditores', () => createUserAs(jefe, mkUser('u-au2', 'Auditor', 'auditor'), 'PU003'));
    await allowed('el jefe de seguridad patrulla (turno propio)', () => setDoc(rref(jefe, 'rondas_turnos', 'turno-jefe'), { id: 'turno-jefe', company_id: A, guard_id: 'u-jefe', status: 'ACTIVE', scheduled_start: sqlTs() }));

    // Un co-administrador con privilegios restringidos
    const adm2Limits = { 'usuarios.privilegios': false, 'usuarios.eliminar': false, 'finanzas.usar': false, 'mensajes.enviar': false };
    await allowed('admin crea un co-administrador restringido', () => createUserAs(admin, mkUser('u-adm2', 'Co-administrador', 'admin', { privilegios: adm2Limits }), 'PA010'));
    const adm2 = await loginAs('PA010');
    equal('el co-administrador entra al panel de administracion', adm2.login.redirect, 'admin.html');
    await allowed('el co-administrador crea un vecino', () => createUserAs(adm2, mkUser('u-v4', 'Vecino del co-admin', 'vecino', { casa: 'Casa 88' }), 'PV004'));
    await allowed('el co-administrador edita un vecino', () => updateDoc(uref(adm2, 'u-v4'), { phone: '5555-4444' }));
    await allowed('el co-administrador ve los codigos de vecinos, guardias, auditores y supervisores', () => getDocs(query(collection(adm2.db, 'codigos'), where('condominioId', '==', A), where('role', 'in', ['vecino', 'policia', 'auditor', 'supervisor']))));
    await denied('pero no los de administradores y operadores (no asigna privilegios)', () => getDocs(query(collection(adm2.db, 'codigos'), where('condominioId', '==', A))));
    await allowed('el co-administrador lee las finanzas', () => getDocs(rcol(adm2, 'finanzas_residentes')));
    await denied('el co-administrador no escribe en las finanzas', () => setDoc(rref(adm2, 'finanzas_movimientos', 'tx-adm2'), { ...finTx, id: 'tx-adm2' }));
    await denied('el co-administrador no elimina usuarios', () => deleteDoc(uref(adm2, 'u-v4')));
    await denied('el co-administrador no envia mensajes', () => setDoc(rref(adm2, 'mensajes', 'msg-adm2'), { id: 'msg-adm2', condominioId: A, fromName: 'Co-admin', toRole: 'all', subject: 'x', body: 'x', read: false, createdAt: ts() }));
    await denied('el co-administrador no asigna privilegios', () => setPriv(adm2, 'u-v4', { 'finanzas.usar': true }));
    await denied('el co-administrador no crea administradores', () => createUserAs(adm2, mkUser('u-adm3', 'Otro admin', 'admin'), 'PA011'));
    await denied('el co-administrador no edita al administrador', () => updateDoc(uref(adm2, 'u-fernando'), { phone: '5555-0000' }));
    await denied('el co-administrador no elimina al administrador', () => deleteDoc(uref(adm2, 'u-fernando')));
    await denied('el co-administrador no se quita las restricciones', () => setPriv(adm2, 'u-adm2', {}));
    await denied('el co-administrador no cambia el codigo del administrador', () => setDoc(doc(adm2.db, 'codigos/PX003'), { condominioId: A, userId: 'u-fernando', role: 'vecino', createdAt: ts() }));
    await denied('el co-administrador no se vuelve admin pleno cambiando su rol', () => updateDoc(uref(adm2, 'u-adm2'), { role: 'operador' }));

    // El administrador de plenos poderes
    await denied('el administrador no se cambia sus propios privilegios', () => setPriv(admin, 'u-fernando', { 'finanzas.usar': false }));
    await denied('el administrador no se elimina a si mismo', () => deleteDoc(uref(admin, 'u-fernando')));
    await allowed('el administrador si edita sus datos', () => updateDoc(uref(admin, 'u-fernando'), { phone: '5555-1234' }));
    await allowed('el administrador asigna privilegios a otro', () => setPriv(admin, 'u-adm2', { ...adm2Limits, 'garita.camara': false }));
    await allowed('el administrador quita los privilegios a la medida (vuelve a los del rol)', () => updateDoc(uref(admin, 'u-adm2'), { privilegios: deleteField() }));
    await allowed('con los privilegios del rol, el co-administrador escribe finanzas', () => setDoc(rref(adm2, 'finanzas_movimientos', 'tx-adm2'), { ...finTx, id: 'tx-adm2', kind: 'extra', auto: false, period: null, concept: 'Cargo de prueba' }));
    await denied('pero la Cuota del mes no la trae su rol (optIn desde el 2026-12-08)', () => setDoc(rref(adm2, 'finanzas_movimientos', 'tx-adm2-fee'), { ...finTx, id: 'tx-adm2-fee' }));
    await denied('los privilegios deben ser un mapa', () => setPriv(admin, 'u-adm2', 'todo'));
    await denied('los privilegios no pueden ser un arreglo', () => setPriv(admin, 'u-adm2', ['finanzas.usar']));
    await denied('los privilegios tienen un tope de tamano', () => setPriv(admin, 'u-adm2', Object.fromEntries(Array.from({ length: 301 }, (_, i) => [`x${i}`, true]))));
    await allowed('admin elimina al co-administrador de prueba', () => deleteDoc(uref(admin, 'u-adm2')));

    // Administrador restringido que pierde el panel: cae en la primera pagina que si le toca
    await allowed('admin crea un administrador sin acceso al panel de administracion', () => createUserAs(admin, mkUser('u-adm4', 'Admin de garita', 'admin', { privilegios: { 'usuarios.panel': false } }), 'PA012'));
    const adm4 = await loginAs('PA012');
    equal('sin panel de administracion el login lo manda a otra pagina', adm4.login.redirect, 'garita.html');

    // Guardia ampliado y restringido
    await denied('el guardia no ve las finanzas por defecto', () => getDocs(rcol(guard, 'finanzas_residentes')));
    await allowed('admin le da al guardia lectura financiera', () => setPriv(admin, 'u-pedro', { 'finanzas.ver': true }));
    await allowed('el guardia ahora lee las finanzas', () => getDocs(rcol(guard, 'finanzas_residentes')));
    await denied('pero no las escribe', () => setDoc(rref(guard, 'finanzas_movimientos', 'tx-guard'), { ...finTx, id: 'tx-guard' }));
    await allowed('admin le quita al guardia operar la garita', () => setPriv(admin, 'u-pedro', { 'garita.operar': false }));
    await denied('el guardia sin garita.operar no registra ingresos', () => updateDoc(rref(guard, 'visitas', 'vis-sec'), { status: 'entered', enteredAt: ts() }));
    await denied('ni escribe en el historial', () => setDoc(rref(guard, 'camera_logs', 'log-guard2'), { id: 'log-guard2', condominioId: A, plate: 'X', status: 'Authorized', reason: '', createdAt: ts() }));
    await denied('ni usa la verificacion de garita', () => httpsCallable(guard.functions, 'verifyAccessCode')({ code: 'VA101' }));
    const guardLogin = await httpsCallable(nobody.functions, 'login')({ code: 'VP103' });
    equal('el guardia sin garita entra a rondas', [guardLogin.data.success, guardLogin.data.redirect], [true, 'rondin/']);
    await allowed('admin le devuelve al guardia los privilegios de su rol', () => updateDoc(uref(admin, 'u-pedro'), { privilegios: deleteField() }));
    await allowed('el guardia vuelve a operar la garita', () => updateDoc(rref(guard, 'visitas', 'vis-sec'), { status: 'entered', enteredAt: ts() }));
    await denied('el guardia vuelve a no ver las finanzas', () => getDocs(rcol(guard, 'finanzas_residentes')));

    // Vecino restringido
    await allowed('admin restringe a Ana: sin visitas, vehiculos ni panico', () => setPriv(admin, 'u-ana', { 'vecino.visitas': false, 'vecino.vehiculos': false, 'panico.activar': false }));
    await allowed('Ana sigue leyendo sus visitas', () => getDocs(query(rcol(ana, 'visitas'), where('userId', '==', 'u-ana'))));
    await denied('Ana ya no crea visitas', () => setDoc(rref(ana, 'visitas', 'vis-ana-r'), { ...visit, id: 'vis-ana-r' }));
    await denied('Ana ya no registra vehiculos', () => setDoc(rref(ana, 'vehiculos', 'veh-ana-r'), { id: 'veh-ana-r', condominioId: A, userId: 'u-ana', plate: 'P-111RES', plateNorm: 'P111RES', brand: '', model: '', color: '', marbeteCode: 'MARR', createdAt: ts() }));
    await denied('Ana ya no activa el boton de panico', () => setDoc(rref(ana, 'alertas_panico', 'pan-ana-r'), panico('pan-ana-r')));
    await allowed('Ana sigue leyendo su ficha', () => getDoc(uref(ana, 'u-ana')));
    await allowed('admin le devuelve a Ana sus privilegios', () => updateDoc(uref(admin, 'u-ana'), { privilegios: deleteField() }));
    await allowed('Ana vuelve a crear visitas', () => setDoc(rref(ana, 'visitas', 'vis-ana-r'), { ...visit, id: 'vis-ana-r' }));
    await allowed('Ana vuelve a activar el panico', () => setDoc(rref(ana, 'alertas_panico', 'pan-ana-r'), panico('pan-ana-r')));
    await denied('Ana no se da privilegios a si misma', () => setPriv(ana, 'u-ana', { 'finanzas.ver': true }));

    // Auditor ampliado y restringido: sigue siendo de solo lectura salvo lo que el administrador le agregue
    await allowed('admin le agrega al auditor enviar mensajes', () => setPriv(admin, 'u-sofia', { 'mensajes.enviar': true }));
    await allowed('el auditor ahora envia un mensaje', () => setDoc(rref(auditor, 'mensajes', 'msg-aud2'), { id: 'msg-aud2', condominioId: A, fromName: 'Auditor', toRole: 'all', subject: 'x', body: 'x', read: false, createdAt: ts() }));
    await denied('pero sigue sin crear usuarios', () => createUserAs(auditor, mkUser('u-v5', 'Nadie', 'vecino'), 'PV005'));
    await allowed('admin le quita al auditor las finanzas', () => setPriv(admin, 'u-sofia', { 'finanzas.ver': false }));
    await denied('el auditor sin finanzas.ver no las lee', () => getDocs(rcol(auditor, 'finanzas_residentes')));
    await allowed('admin le devuelve al auditor sus privilegios', () => updateDoc(uref(admin, 'u-sofia'), { privilegios: deleteField() }));
    await allowed('el auditor vuelve a leer las finanzas', () => getDocs(rcol(auditor, 'finanzas_residentes')));
    await denied('y vuelve a no enviar mensajes', () => setDoc(rref(auditor, 'mensajes', 'msg-aud3'), { id: 'msg-aud3', condominioId: A, fromName: 'Auditor', toRole: 'all', subject: 'x', body: 'x', read: false, createdAt: ts() }));

    // Supervisor: registrar guardias es un privilegio que se puede quitar
    await allowed('admin le quita al supervisor registrar guardias', () => setPriv(admin, 'u-samuel', { 'guardias.crear': false }));
    await denied('el supervisor sin guardias.crear no crea guardias', () => createUserAs(sup, mkUser('u-g3', 'Guardia', 'policia'), 'PG003'));
    await allowed('admin se lo devuelve', () => updateDoc(uref(admin, 'u-samuel'), { privilegios: deleteField() }));
    await allowed('el supervisor vuelve a crear guardias', () => createUserAs(sup, mkUser('u-g3', 'Guardia', 'policia'), 'PG003'));
    await denied('el supervisor no crea vecinos', () => createUserAs(sup, mkUser('u-v6', 'Vecino', 'vecino'), 'PV006'));

    // Codigos de acceso: ver codigos no da acceso a las cuentas de administradores y operadores
    await allowed('admin crea al operador que ve codigos', () => createUserAs(admin, mkUser('u-cod', 'Ve codigos', 'operador', { privilegios: { 'usuarios.ver': true, 'usuarios.codigos': true } }), 'PQ001'));
    const cod = await loginAs('PQ001');
    equal('un operador que solo ve codigos no tiene pagina a la que entrar', [cod.login.success, cod.login.error], [false, 'Su usuario no tiene accesos asignados. Contacte al administrador.']);
    await allowed('admin le agrega ver el historial para que pueda entrar', () => setPriv(admin, 'u-cod', { 'usuarios.ver': true, 'usuarios.codigos': true, 'garita.camara': true, 'visitas.ver': true, 'garita.operar': true }));
    const cod2 = await loginAs('PQ001');
    await allowed('ve los codigos de vecinos, guardias, auditores y supervisores', () => getDocs(query(collection(cod2.db, 'codigos'), where('condominioId', '==', A), where('role', 'in', ['vecino', 'policia', 'auditor', 'supervisor']))));
    await allowed('ve el codigo de un vecino', () => getDoc(doc(cod2.db, 'codigos/VA101')));
    await denied('no ve la lista completa (incluye administradores)', () => getDocs(query(collection(cod2.db, 'codigos'), where('condominioId', '==', A))));
    await denied('no ve el codigo del administrador', () => getDoc(doc(cod2.db, 'codigos/VF100')));
    await denied('no ve los codigos de operadores', () => getDocs(query(collection(cod2.db, 'codigos'), where('condominioId', '==', A), where('role', '==', 'operador'))));
    await denied('no borra el codigo del administrador', () => deleteDoc(doc(cod2.db, 'codigos/VF100')));
    await allowed('si cambia el codigo de un vecino', () => setDoc(doc(cod2.db, 'codigos/PZ701'), { condominioId: A, userId: 'u-v4', role: 'vecino', createdAt: ts() }));
    await denied('el codigo debe llevar el rol real del usuario', () => setDoc(doc(cod2.db, 'codigos/PZ702'), { condominioId: A, userId: 'u-v4', role: 'admin', createdAt: ts() }));
    await allowed('borra un codigo de vecino', () => deleteDoc(doc(cod2.db, 'codigos/PZ701')));
    await denied('no apunta un codigo al administrador', () => setDoc(doc(cod2.db, 'codigos/PZ703'), { condominioId: A, userId: 'u-fernando', role: 'admin', createdAt: ts() }));

    // Un guardia, auditor, supervisor o vecino no puede tener "asignar privilegios": solo administradores y operadores
    await denied('un guardia no puede recibir usuarios.privilegios', () => setPriv(admin, 'u-pedro', { 'usuarios.privilegios': true }));
    await denied('un vecino no puede recibir usuarios.privilegios', () => setPriv(admin, 'u-ana', { 'usuarios.privilegios': true }));
    await allowed('un operador si puede recibir usuarios.privilegios', () => setPriv(admin, 'u-cod', { 'usuarios.ver': true, 'usuarios.codigos': true, 'usuarios.privilegios': true, 'usuarios.editar': true, 'garita.operar': true, 'visitas.ver': true }));
    await allowed('con asignar privilegios ve el codigo del administrador', () => getDoc(doc(cod2.db, 'codigos/VF100')));
    await allowed('y ve toda la lista de codigos', () => getDocs(query(collection(cod2.db, 'codigos'), where('condominioId', '==', A))));
    await allowed('admin le quita los privilegios de codigos', () => setPriv(admin, 'u-cod', { 'usuarios.ver': true, 'usuarios.eliminar': true, 'usuarios.codigos': true, 'garita.operar': true, 'visitas.ver': true }));

    // Eliminar usuarios sirve para el borrado en cascada de un usuario, no para vaciar visitas y vehiculos ajenos
    await allowed('admin crea un vecino con visita y vehiculo para borrarlo', async () => {
        await createUserAs(admin, mkUser('u-v7', 'Vecino a eliminar', 'vecino', { casa: 'Casa 7' }), 'PV007');
        await setDoc(rref(admin, 'visitas', 'vis-v7'), { id: 'vis-v7', condominioId: A, userId: 'u-v7', visitorName: 'Visita', visitorInfo: '', vehiclePlate: '', plateNorm: '', visitDate: localDate(0), visitTime: null, casa: 'Casa 7', qrCode: 'VISV7', status: 'pending', visitType: null, endDate: null, enteredAt: null, createdAt: ts() });
        await setDoc(rref(admin, 'vehiculos', 'veh-v7'), { id: 'veh-v7', condominioId: A, userId: 'u-v7', plate: 'P-777V7', plateNorm: 'P777V7', brand: '', model: '', color: '', marbeteCode: 'MARV7', createdAt: ts() });
    });
    const del = await loginAs('PQ001');
    await denied('quien elimina usuarios no borra visitas de otros vecinos', () => deleteDoc(rref(del, 'visitas', 'vis-sec')));
    await denied('ni vehiculos de vecinos que siguen existiendo', () => deleteDoc(rref(del, 'vehiculos', 'veh-ana-1')));
    await denied('ni la visita de un vecino que no se elimina', () => deleteDoc(rref(del, 'visitas', 'vis-v7')));
    await denied('no elimina a un administrador', () => deleteDoc(uref(del, 'u-fernando')));
    await allowed('si elimina a un vecino con su codigo, visitas y vehiculos en la misma operacion', async () => {
        const batch = writeBatch(del.db);
        batch.delete(doc(del.db, 'codigos/PV007'));
        batch.delete(rref(del, 'visitas', 'vis-v7'));
        batch.delete(rref(del, 'vehiculos', 'veh-v7'));
        batch.delete(uref(del, 'u-v7'));
        return batch.commit();
    });

    // Configuracion en solo lectura: usuarios.panel + usuarios.ver
    await allowed('admin crea un operador de solo lectura', () => createUserAs(admin, mkUser('u-ro', 'Solo lectura', 'operador', { privilegios: { 'usuarios.panel': true, 'usuarios.ver': true } }), 'PO777'));
    const ro = await loginAs('PO777');
    equal('el operador de solo lectura entra al panel de administracion', ro.login.redirect, 'admin.html');
    await allowed('ve la lista de usuarios', () => getDocs(rcol(ro, 'usuarios')));
    await denied('no edita usuarios', () => updateDoc(uref(ro, 'u-ana'), { phone: '5555-0000' }));
    await denied('no crea usuarios', () => createUserAs(ro, mkUser('u-v8', 'Nadie', 'vecino'), 'PV008'));
    await denied('no ve las plantillas del condominio (Configuracion solo le muestra las del sistema)', () => getDocs(rcol(ro, 'plantillas_privilegios')));
    await denied('no ve codigos de acceso', () => getDocs(query(collection(ro.db, 'codigos'), where('condominioId', '==', A))));
    await denied('no cambia privilegios', () => setPriv(ro, 'u-ana', { 'finanzas.ver': true }));

    // Plantillas de privilegios del condominio
    const plantilla = { id: 'plt-1', condominioId: A, name: 'Portero de turno', role: 'operador', description: '', claves: ['garita.operar', 'usuarios.ver', 'visitas.ver'], updatedAt: ts() };
    await allowed('admin guarda una plantilla del condominio', () => setDoc(rref(admin, 'plantillas_privilegios', 'plt-1'), plantilla));
    await allowed('admin lee las plantillas', () => getDocs(rcol(admin, 'plantillas_privilegios')));
    await denied('una plantilla necesita una lista de claves', () => setDoc(rref(admin, 'plantillas_privilegios', 'plt-2'), { ...plantilla, id: 'plt-2', claves: 'todas' }));
    await denied('una plantilla no puede ser de otro condominio', () => setDoc(rref(admin, 'plantillas_privilegios', 'plt-3'), { ...plantilla, id: 'plt-3', condominioId: B }));
    await denied('el contador no guarda plantillas de privilegios', () => setDoc(rref(cont, 'plantillas_privilegios', 'plt-4'), { ...plantilla, id: 'plt-4' }));
    await denied('un usuario de otro condominio no ve las plantillas', async () => {
        const otro = await loginAs('LJ201');
        return getDocs(collection(otro.db, `condominios/${A}/plantillas_privilegios`));
    });
    await allowed('admin elimina la plantilla', () => deleteDoc(rref(admin, 'plantillas_privilegios', 'plt-1')));
    await allowed('el master guarda una plantilla de un condominio', () => setDoc(rref(master, 'plantillas_privilegios', 'plt-m'), { ...plantilla, id: 'plt-m', name: 'Del master' }));
    await allowed('el master la elimina', () => deleteDoc(rref(master, 'plantillas_privilegios', 'plt-m')));

    // Eliminar usuarios: quien puede eliminar tambien limpia sus codigos
    await allowed('admin elimina a la secretaria con su codigo', async () => {
        const batch = writeBatch(admin.db);
        batch.delete(doc(admin.db, 'codigos/PS001'));
        batch.delete(uref(admin, 'u-sec'));
        return batch.commit();
    });
    await allowed('admin elimina al guardia RONDIN con su codigo', async () => {
        const batch = writeBatch(admin.db);
        batch.delete(doc(admin.db, 'codigos/PGR01'));
        batch.delete(uref(admin, 'u-grd'));
        return batch.commit();
    });
    await allowed('admin elimina al garitero con su codigo', async () => {
        const batch = writeBatch(admin.db);
        batch.delete(doc(admin.db, 'codigos/PT001'));
        batch.delete(uref(admin, 'u-gar'));
        return batch.commit();
    });
    const goneLogin = await httpsCallable(nobody.functions, 'login')({ code: 'PS001' });
    equal('un usuario eliminado ya no entra', goneLogin.data.success, false);

    // ───────── Privilegios por accion: Sistema Financiero (OIKOS), RONDIN y las llaves nuevas de SISDEL ─────────
    console.log('\nPrivilegios por accion');
    // Operador con solo las acciones indicadas (al activar una accion se activa su paraguas y lo que necesita);
    // recibe mensajes como todos los operadores
    const opWith = async (id, code, name, keys) => {
        const wanted = new Set(['mensajes.recibir']);
        keys.forEach((k) => PRIV.toggle(wanted, k, true));
        if (!PRIV.landing('operador', PRIV.toOverrides('operador', wanted))) PRIV.toggle(wanted, 'usuarios.panel', true);
        await createUserAs(admin, mkUser(id, name, 'operador', { privilegios: PRIV.toOverrides('operador', wanted) }), code);
        return loginAs(code);
    };
    const nowT = ts();
    const mv = (id, extra) => ({ id, date: nowT, amount: 100, concept: 'Prueba', resiId: 'u-ana', created_at: nowT, updated_at: nowT, ...extra });
    const annul = () => ({ deleted: true, deleted_at: ts(), deleted_reason: 'prueba', updated_at: ts() });
    const unannul = () => ({ deleted: false, updated_at: ts() });
    const mref = (c, id) => rref(c, 'finanzas_movimientos', id);
    const xref = (c, id) => rref(c, 'finanzas_residentes', id);
    const cfgRef = (c) => rref(c, 'finanzas_config', 'oikos_settings');
    const patchCfg = (c, fields) => setDoc(cfgRef(c), { ...fields, updated_at: ts() }, { merge: true });
    const setupDocs = [
        mv('fin-in-1', { type: 'income', receiptNum: 'T-1' }), mv('fin-in-2', { type: 'income', receiptNum: 'T-2' }), mv('fin-in-3', { type: 'income', receiptNum: 'T-3' }),
        mv('fin-in-4', { type: 'income', receiptNum: 'T-4' }), mv('fin-eg-1', { type: 'expense', resiId: null }), mv('fin-eg-2', { type: 'expense', resiId: null }),
        mv('fin-eg-3', { type: 'expense', resiId: null }), mv('fin-ch-1', { type: 'charge', kind: 'extra' }), mv('fin-ch-2', { type: 'charge', kind: 'fee', period: '2030-01', manual: true }),
        mv('fin-ch-2b', { type: 'charge', kind: 'fee', period: '2030-02', manual: true }), mv('fin-ch-3', { type: 'charge', kind: 'extra' })
    ];
    for (const d of setupDocs) await setDoc(mref(admin, d.id), d);
    // Un pago viejo (de enero): "deshacer" ya no lo alcanza
    await setDoc(mref(admin, 'fin-in-old'), mv('fin-in-old', { type: 'income', created_at: '2026-01-01T10:00:00.000Z', updated_at: '2026-01-01T10:00:00.000Z' }));
    for (const id of ['res-t1', 'res-t2', 'res-t3', 'res-t4']) await setDoc(xref(admin, id), { id, dpi: '111', notes: '', status: 'active', feeFrom: '2026-11', updated_at: nowT });
    await setDoc(mref(admin, 'fin-in-2'), { ...setupDocs[1], ...annul() });
    await allowed('admin (acceso de siempre) registra todos los tipos de movimiento', async () => {
        await setDoc(mref(admin, 'adm-in'), mv('adm-in', { type: 'income' }));
        await setDoc(mref(admin, 'adm-eg'), mv('adm-eg', { type: 'expense', resiId: null }));
        await setDoc(mref(admin, 'adm-ch'), mv('adm-ch', { type: 'charge', kind: 'extra' }));
        await setDoc(mref(admin, 'adm-fee'), mv('adm-fee', { type: 'charge', kind: 'fee', period: '2029-01', auto: true }));
    });
    await allowed('admin anula un movimiento de cada tipo', async () => {
        await updateDoc(mref(admin, 'adm-in'), annul());
        await updateDoc(mref(admin, 'adm-eg'), annul());
        await updateDoc(mref(admin, 'adm-ch'), annul());
    });
    // Quien anula (2026-12-04, ventana Anular de OIKOS): se anota la sesion; nadie anota a otro y no se cambia despues
    for (const id of ['adm-in-by', 'adm-in-by2', 'adm-eg-by']) await setDoc(mref(admin, id), mv(id, id === 'adm-eg-by' ? { type: 'expense', resiId: null } : { type: 'income' }));
    await denied('nadie anota que anulo otro usuario', () => updateDoc(mref(admin, 'adm-in-by'), { ...annul(), deleted_by: 'u-otro', deleted_by_name: 'Otro' }));
    await denied('el nombre de quien anula es un texto corto', () => updateDoc(mref(admin, 'adm-in-by2'), { ...annul(), deleted_by: admin.auth.currentUser.uid, deleted_by_name: 'x'.repeat(121) }));
    await allowed('admin anula un pago anotando que fue el', () => updateDoc(mref(admin, 'adm-in-by'), { ...annul(), deleted_by: admin.auth.currentUser.uid, deleted_by_name: 'Admin' }));
    await allowed('admin anula un egreso anotando que fue el', () => updateDoc(mref(admin, 'adm-eg-by'), { ...annul(), deleted_by: admin.auth.currentUser.uid, deleted_by_name: 'Admin' }));
    await denied('quien anulo no se cambia despues', () => updateDoc(mref(admin, 'adm-in-by'), { deleted_by_name: 'Otro nombre', updated_at: ts() }));
    await allowed('una anulacion sin quien (la version anterior de OIKOS) sigue valiendo', () => updateDoc(mref(admin, 'adm-in-by2'), annul()));
    // Corregir a que se aplico un pago (2026-12-11, privilegio de gerente finanzas.pagos_aplicar): solo el reparto y el rastro
    // allocFix, que solo crece; quien corrige es la sesion; un cajero no; un pago anulado tampoco
    for (const id of ['adm-in-fix', 'adm-in-fix2']) await setDoc(mref(admin, id), mv(id, { type: 'income' }));
    const fixOf = (by, reason = 'El vecino pago noviembre') => ({ at: ts(), by, byName: 'Quien', reason, before: { alloc: null, allocTo: null }, after: { alloc: { fee: 500 }, allocTo: ['fin-ch-2'] } });
    const fixUid = () => admin.auth.currentUser.uid;
    await allowed('admin corrige a que se aplico un pago (reparto + rastro)', () => updateDoc(mref(admin, 'adm-in-fix'), { alloc: { fee: 500 }, allocTo: ['fin-ch-2'], allocFix: [fixOf(fixUid())], updated_at: ts() }));
    await allowed('y lo vuelve a corregir: el rastro crece y lo de antes queda igual', async () => {
        const prev = (await getDoc(mref(admin, 'adm-in-fix'))).data().allocFix;
        await updateDoc(mref(admin, 'adm-in-fix'), { alloc: { maintenance: 500 }, allocTo: ['fin-ch-2'], allocFix: prev.concat([fixOf(fixUid(), 'Era otro mes')]), updated_at: ts() });
    });
    await denied('no se borra ni se cambia el rastro de antes', async () => {
        const prev = (await getDoc(mref(admin, 'adm-in-fix'))).data().allocFix;
        await updateDoc(mref(admin, 'adm-in-fix'), { alloc: { fee: 500 }, allocTo: ['fin-ch-2'], allocFix: [{ ...prev[0], reason: 'Otro motivo' }, prev[1], fixOf(fixUid())], updated_at: ts() });
    });
    await denied('el reparto no cambia sin dejar el rastro', () => updateDoc(mref(admin, 'adm-in-fix2'), { alloc: { fee: 500 }, allocTo: ['fin-ch-2'], updated_at: ts() }));
    await denied('nadie anota que corrigio otro usuario', () => updateDoc(mref(admin, 'adm-in-fix2'), { alloc: { fee: 500 }, allocTo: ['fin-ch-2'], allocFix: [fixOf('u-otro')], updated_at: ts() }));
    await denied('la correccion lleva motivo (5 letras o mas)', () => updateDoc(mref(admin, 'adm-in-fix2'), { alloc: { fee: 500 }, allocTo: ['fin-ch-2'], allocFix: [fixOf(fixUid(), 'x')], updated_at: ts() }));
    await denied('corregir no cambia el monto ni el residente', () => updateDoc(mref(admin, 'adm-in-fix2'), { amount: 1, alloc: { fee: 1 }, allocTo: ['fin-ch-2'], allocFix: [fixOf(fixUid())], updated_at: ts() }));
    await denied('un pago anulado no se corrige', () => updateDoc(mref(admin, 'adm-in-by'), { alloc: { fee: 500 }, allocTo: ['fin-ch-2'], allocFix: [fixOf(fixUid())], updated_at: ts() }));
    await allowed('admin cambia la cuota y los datos generales', () => patchCfg(admin, { fee: 300, chargeDay: 2, currency: 'GTQ', customIncomeConcepts: ['Parqueo'], customExpenseConcepts: ['Jardin'] }));
    await allowed('admin edita y finiquita residentes', async () => {
        await updateDoc(xref(admin, 'res-t4'), { dpi: '444', updated_at: ts() });
        await updateDoc(xref(admin, 'res-t4'), { status: 'closed', closedAt: ts(), closeReason: 'x', updated_at: ts() });
    });

    // Cajero: solo registra pagos
    const cajero = await opWith('u-caj', 'PCAJ1', 'Cajero', ['finanzas.pagos_registrar']);
    await allowed('cajero lee los movimientos', () => getDocs(rcol(cajero, 'finanzas_movimientos')));
    await allowed('cajero registra un pago', () => setDoc(mref(cajero, 'caj-in'), mv('caj-in', { type: 'income', receiptNum: 'C-1', receiptImg: 'data:image/jpeg;base64,AAAA' })));
    await denied('un pago en cero es rechazado', () => setDoc(mref(cajero, 'caj-cero'), mv('caj-cero', { type: 'income', amount: 0 })));
    await denied('un pago negativo es rechazado (seria un cargo escondido)', () => setDoc(mref(cajero, 'caj-neg'), mv('caj-neg', { type: 'income', amount: -500 })));
    await denied('un monto como texto es rechazado', () => setDoc(mref(cajero, 'caj-txt'), mv('caj-txt', { type: 'income', amount: '500' })));
    await denied('el administrador tampoco registra un egreso negativo', () => setDoc(mref(admin, 'adm-neg'), mv('adm-neg', { type: 'expense', amount: -1, resiId: null })));
    await allowed('cajero deja su sello en un residente (registrar un pago lo re-sella)', () => updateDoc(xref(cajero, 'res-t1'), { updated_at: ts() }));
    await allowed('cajero avanza el contador de recibos', () => patchCfg(cajero, { receiptCounter: 7 }));
    await allowed('cajero marca un vecino nuevo para cobrarse desde este mes', () => setDoc(xref(cajero, 'res-min'), { id: 'res-min', feeFrom: '2026-11', updated_at: ts() }));
    await denied('cajero no registra egresos', () => setDoc(mref(cajero, 'caj-eg'), mv('caj-eg', { type: 'expense', resiId: null })));
    await denied('cajero no crea cargos especiales', () => setDoc(mref(cajero, 'caj-ch'), mv('caj-ch', { type: 'charge', kind: 'extra' })));
    await denied('cajero no genera cuotas automaticas', () => setDoc(mref(cajero, 'fee_u-ana_2031-01'), mv('fee_u-ana_2031-01', { type: 'charge', kind: 'fee', period: '2031-01', auto: true })));
    await denied('cajero no anula pagos', () => updateDoc(mref(cajero, 'fin-in-1'), annul()));
    await denied('cajero no corrige a que se aplico un pago', () => updateDoc(mref(cajero, 'fin-in-1'), { alloc: { fee: 500 }, allocTo: ['fin-ch-2'], allocFix: [{ at: ts(), by: cajero.auth.currentUser.uid, byName: 'Cajero', reason: 'El vecino pago noviembre', before: {}, after: {} }], updated_at: ts() }));
    await denied('cajero no reasigna el periodo de una cuota', () => updateDoc(mref(cajero, 'fin-ch-2'), { period: '2030-05', updated_at: ts() }));
    await allowed('cajero si migra un cargo viejo sin periodo (lo hace OIKOS al abrir)', async () => {
        // Un cargo de antes de que OIKOS guardara periodo y tipo: ya no se puede crear asi, se siembra sin pasar por las reglas
        const legacy = await fetch(`http://${EMULATOR.firestore}/v1/projects/${PROJECT_ID}/databases/(default)/documents/condominios/${A}/finanzas_movimientos/fin-ch-old`, {
            method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { id: { stringValue: 'fin-ch-old' }, type: { stringValue: 'charge' }, amount: { integerValue: '100' }, concept: { stringValue: 'Cuota - Enero 2026' }, resiId: { stringValue: 'u-ana' }, updated_at: { stringValue: ts() } } })
        });
        if (!legacy.ok) throw new Error(`no se pudo sembrar el cargo viejo: ${legacy.status}`);
        await updateDoc(mref(cajero, 'fin-ch-old'), { period: '2026-01', kind: 'fee', updated_at: ts() });
    });
    await denied('cajero no cambia el monto de un pago', () => updateDoc(mref(cajero, 'fin-in-1'), { amount: 5000, updated_at: ts() }));
    await denied('cajero no cambia la cuota', () => patchCfg(cajero, { fee: 999 }));
    await denied('cajero no cambia la moneda', () => patchCfg(cajero, { currency: 'USD' }));
    await denied('cajero no agrega conceptos de ingreso', () => patchCfg(cajero, { customIncomeConcepts: ['Otro'] }));
    await denied('cajero no cambia el DPI de un residente', () => updateDoc(xref(cajero, 'res-t1'), { dpi: '999', updated_at: ts() }));
    await denied('cajero no finiquita residentes', () => updateDoc(xref(cajero, 'res-t1'), { status: 'closed', closedAt: ts(), updated_at: ts() }));
    await denied('cajero no registra residentes con datos', () => setDoc(xref(cajero, 'res-nuevo'), { id: 'res-nuevo', dpi: '555', updated_at: ts() }));
    await denied('cajero no borra movimientos', () => deleteDoc(mref(cajero, 'caj-in')));
    await denied('un usuario de otro condominio no escribe movimientos', async () => { const otro = await loginAs('LJ201'); return setDoc(doc(otro.db, `condominios/${A}/finanzas_movimientos/x`), mv('x', { type: 'income' })); });

    // Anular: pagos, egresos y cargos son privilegios distintos
    const anulaPagos = await opWith('u-anp', 'PANU1', 'Anula pagos', ['finanzas.pagos_anular']);
    await allowed('quien anula pagos anula un pago', () => updateDoc(mref(anulaPagos, 'fin-in-1'), annul()));
    await denied('pero no un egreso', () => updateDoc(mref(anulaPagos, 'fin-eg-1'), annul()));
    await denied('ni un cargo', () => updateDoc(mref(anulaPagos, 'fin-ch-1'), annul()));
    await denied('ni devuelve una anulacion (eso es deshacer)', () => updateDoc(mref(anulaPagos, 'fin-in-1'), unannul()));
    await denied('ni registra pagos', () => setDoc(mref(anulaPagos, 'anp-in'), mv('anp-in', { type: 'income' })));
    const anulaEgresos = await opWith('u-ane', 'PANU2', 'Anula egresos', ['finanzas.egresos_anular']);
    await allowed('quien anula egresos anula un egreso', () => updateDoc(mref(anulaEgresos, 'fin-eg-1'), annul()));
    await denied('pero no un pago', () => updateDoc(mref(anulaEgresos, 'fin-in-3'), annul()));
    const egresero = await opWith('u-egr', 'PEGR1', 'Egresos', ['finanzas.egresos_registrar']);
    await allowed('quien registra egresos registra un egreso', () => setDoc(mref(egresero, 'egr-eg'), mv('egr-eg', { type: 'expense', resiId: null })));
    await allowed('y agrega categorias de egreso', () => patchCfg(egresero, { customExpenseConcepts: ['Reparaciones'] }));
    await denied('pero no registra pagos', () => setDoc(mref(egresero, 'egr-in'), mv('egr-in', { type: 'income' })));
    await denied('ni anula egresos', () => updateDoc(mref(egresero, 'fin-eg-2'), annul()));
    await denied('ni agrega conceptos de ingreso', () => patchCfg(egresero, { customIncomeConcepts: ['Otro'] }));

    // Cuotas y cargos
    const cuotero = await opWith('u-cuo', 'PCUO1', 'Cuota del mes', ['finanzas.cuotas_mes']);
    await allowed('cuota del mes: genera la cuota automatica', () => setDoc(mref(cuotero, 'fee_u-ana_2031-01'), mv('fee_u-ana_2031-01', { type: 'charge', kind: 'fee', period: '2031-01', auto: true })));
    await allowed('cuota del mes: aplica la cuota manual', () => setDoc(mref(cuotero, 'fee_u-ana_2031-02'), mv('fee_u-ana_2031-02', { type: 'charge', kind: 'fee', period: '2031-02', manual: true, auto: false })));
    await denied('cuota del mes: no crea cargos especiales', () => setDoc(mref(cuotero, 'cuo-ch'), mv('cuo-ch', { type: 'charge', kind: 'extra' })));
    await denied('cuota del mes: no registra pagos', () => setDoc(mref(cuotero, 'cuo-in'), mv('cuo-in', { type: 'income' })));
    await denied('cuota del mes: no anula cargos', () => updateDoc(mref(cuotero, 'fin-ch-3'), annul()));
    const cargos = await opWith('u-car', 'PCAR1', 'Cargos', ['finanzas.cargos_crear']);
    await allowed('cargos: crea un cargo especial', () => setDoc(mref(cargos, 'car-ch'), mv('car-ch', { type: 'charge', kind: 'extra' })));
    await allowed('cargos: crea una cuota manual', () => setDoc(mref(cargos, 'fee_u-ana_2031-03'), mv('fee_u-ana_2031-03', { type: 'charge', kind: 'fee', period: '2031-03', manual: true, auto: false })));
    await allowed('cargos: agrega conceptos de ingreso', () => patchCfg(cargos, { customIncomeConcepts: ['Multa'] }));
    await denied('cargos: no genera cuotas automaticas', () => setDoc(mref(cargos, 'fee_u-ana_2031-04'), mv('fee_u-ana_2031-04', { type: 'charge', kind: 'fee', period: '2031-04', auto: true })));
    await denied('cargos: no anula cargos', () => updateDoc(mref(cargos, 'fin-ch-3'), annul()));
    await denied('cargos: no agrega conceptos de egreso', () => patchCfg(cargos, { customExpenseConcepts: ['Otro'] }));
    // Cargar cuotas por mes empieza apagado (optIn, childOn en las reglas): solo vale marcado en el usuario
    const meses = await opWith('u-mes', 'PMES1', 'Cuotas por mes', ['finanzas.cuotas_meses']);
    await allowed('cuotas por mes (marcado): aplica una cuota manual', () => setDoc(mref(meses, 'fee_u-ana_2031-05'), mv('fee_u-ana_2031-05', { type: 'charge', kind: 'fee', period: '2031-05', manual: true, auto: false })));
    await denied('cuotas por mes: no genera cuotas automaticas', () => setDoc(mref(meses, 'fee_u-ana_2031-06'), mv('fee_u-ana_2031-06', { type: 'charge', kind: 'fee', period: '2031-06', auto: true })));
    await denied('cuotas por mes: no crea cargos especiales', () => setDoc(mref(meses, 'mes-ch'), mv('mes-ch', { type: 'charge', kind: 'extra' })));
    const sinMeses = await opWith('u-smes', 'PSME1', 'Sin cuotas por mes', ['finanzas.residentes_editar']);
    await denied('sin cuotas por mes marcado (aunque tenga el paraguas) no aplica una cuota manual', () => setDoc(mref(sinMeses, 'fee_u-ana_2031-07'), mv('fee_u-ana_2031-07', { type: 'charge', kind: 'fee', period: '2031-07', manual: true, auto: false })));
    const anulaCargos = await opWith('u-anc', 'PANC1', 'Anula cargos', ['finanzas.cargos_anular']);
    await allowed('anular cargos: anula un cargo especial', () => updateDoc(mref(anulaCargos, 'fin-ch-1'), annul()));
    await allowed('anular cargos: anula una cuota', () => updateDoc(mref(anulaCargos, 'fin-ch-2'), annul()));
    await denied('anular cargos: no anula pagos', () => updateDoc(mref(anulaCargos, 'fin-in-3'), annul()));
    const corrige = await opWith('u-cor', 'PCOR1', 'Corrige cuotas', ['finanzas.cuotas_corregir']);
    await allowed('corregir cuotas: anula una cuota duplicada', () => updateDoc(mref(corrige, 'fin-ch-2b'), annul()));
    await denied('corregir cuotas: no anula cargos especiales', () => updateDoc(mref(corrige, 'fin-ch-3'), annul()));
    const deshace = await opWith('u-des', 'PDES1', 'Deshacer', ['finanzas.deshacer']);
    await allowed('deshacer: devuelve una anulacion', () => updateDoc(mref(deshace, 'fin-in-2'), unannul()));
    // Anular pagos y egresos es privilegio de gerente (2026-11-18): deshacer ya no los anula; si quita el alta de un cargo
    await denied('deshacer: ya no quita el alta de un pago (anular pagos es privilegio de gerente)', () => updateDoc(mref(deshace, 'fin-in-3'), annul()));
    await allowed('deshacer: quita el alta de un cargo reciente (lo anula)', () => updateDoc(mref(deshace, 'fin-ch-3'), annul()));
    await denied('deshacer: no anula un pago viejo (solo alcanza lo hecho en las ultimas 2 horas)', () => updateDoc(mref(deshace, 'fin-in-old'), annul()));
    await denied('deshacer: no cambia montos', () => updateDoc(mref(deshace, 'fin-in-4'), { amount: 1, updated_at: ts() }));
    await denied('deshacer: no registra pagos', () => setDoc(mref(deshace, 'des-in'), mv('des-in', { type: 'income' })));

    // Configuracion: cuota y cobro, datos generales y conceptos
    const cfgCuota = await opWith('u-cfc', 'PCFC1', 'Cuota y cobro', ['finanzas.config_cuota']);
    await allowed('config cuota: cambia el desglose de la cuota (mantenimiento, agua...)', () => patchCfg(cfgCuota, { fee: 500, feeBreakdown: { maintenance: 400, water: 100, garbage: 0, electricity: 0, other: 0 } }));
    await allowed('config cuota: cambia el precio del agua (paja completa y media paja)', () => patchCfg(cfgCuota, { waterUnitPrice: 160, waterHalfPrice: 100 }));
    await allowed('config cuota: cambia cuota, dia, gracia y modo', () => patchCfg(cfgCuota, { fee: 350, chargeDay: 5, graceDays: 3, feeMode: 'manual' }));
    await denied('config cuota: no cambia la moneda', () => patchCfg(cfgCuota, { currency: 'USD' }));
    await denied('config cuota: no cambia el nombre', () => patchCfg(cfgCuota, { name: 'Otro' }));
    const cfgGen = await opWith('u-cfg', 'PCFG1', 'Datos generales', ['finanzas.config_general']);
    await allowed('config general: cambia moneda, idioma, nombre y tema', () => patchCfg(cfgGen, { currency: 'GTQ', lang: 'es', name: 'Villa Ferrer', theme: 'light' }));
    await denied('config general: no cambia el desglose de la cuota', () => patchCfg(cfgGen, { feeBreakdown: { maintenance: 1 } }));
    await denied('config general: no cambia la cuota', () => patchCfg(cfgGen, { fee: 1 }));
    await denied('config general: no cambia el precio del agua', () => patchCfg(cfgGen, { waterUnitPrice: 1 }));
    await denied('config general: no cambia el precio de la media paja', () => patchCfg(cfgGen, { waterHalfPrice: 1 }));
    await denied('config cuota: no mezcla el precio del agua con la moneda', () => patchCfg(cfgCuota, { waterUnitPrice: 90, currency: 'USD' }));
    await denied('config general: no cambia el modo de cobro', () => patchCfg(cfgGen, { feeMode: 'auto' }));
    const cfgCon = await opWith('u-cfn', 'PCFN1', 'Conceptos', ['finanzas.config_conceptos']);
    await allowed('config conceptos: edita ambas listas', () => patchCfg(cfgCon, { customIncomeConcepts: ['A'], customExpenseConcepts: ['B'] }));
    await denied('config conceptos: no cambia la cuota', () => patchCfg(cfgCon, { fee: 1 }));
    await denied('config conceptos: no cambia datos desconocidos (se tratan como generales)', () => patchCfg(cfgCon, { campoNuevo: 1 }));

    // Residentes: editar, finiquitar y eliminar son privilegios distintos
    const resEd = await opWith('u-red', 'PRED1', 'Edita residentes', ['finanzas.residentes_editar']);
    await allowed('residentes: editar cambia el DPI', () => updateDoc(xref(resEd, 'res-t1'), { dpi: '222', notes: 'n', updated_at: ts() }));
    await denied('residentes: editar no finiquita', () => updateDoc(xref(resEd, 'res-t1'), { status: 'closed', closedAt: ts(), updated_at: ts() }));
    await denied('residentes: editar no elimina', () => updateDoc(xref(resEd, 'res-t1'), { deleted: true, updated_at: ts() }));
    const resFin = await opWith('u-rfi', 'PRFI1', 'Finiquita', ['finanzas.residentes_finiquitar']);
    await allowed('residentes: finiquitar cierra la relacion', () => updateDoc(xref(resFin, 'res-t2'), { status: 'closed', closedAt: ts(), closeReason: 'Mudanza', closeNotes: '', updated_at: ts() }));
    await allowed('residentes: finiquitar reactiva', () => updateDoc(xref(resFin, 'res-t2'), { status: 'active', reactivatedAt: ts(), feeFrom: '2026-12', updated_at: ts() }));
    await denied('residentes: finiquitar no edita el DPI', () => updateDoc(xref(resFin, 'res-t2'), { dpi: '9', updated_at: ts() }));
    await denied('residentes: finiquitar no elimina', () => updateDoc(xref(resFin, 'res-t2'), { deleted: true, updated_at: ts() }));
    const resEl = await opWith('u-rel', 'PREL1', 'Elimina residentes', ['finanzas.residentes_eliminar']);
    await denied('residentes: eliminar no edita el DPI', () => updateDoc(xref(resEl, 'res-t3'), { dpi: '9', updated_at: ts() }));
    await allowed('residentes: eliminar marca al residente como eliminado', () => updateDoc(xref(resEl, 'res-t3'), { deleted: true, updated_at: ts() }));
    await denied('residentes: nunca se borra el documento', () => deleteDoc(xref(resEl, 'res-t3')));

    // Finiquitar y eliminar residentes los trae el administrador; a cualquier otro usuario hay que marcarselos
    // (pedido del dueno, 2026-11-17): un operador con TODO el Sistema Financiero no los tiene si no se le marcaron
    for (const id of ['res-t6', 'res-t7', 'res-t8', 'res-t9']) await setDoc(xref(admin, id), { id, dpi: '111', notes: '', status: 'active', feeFrom: '2026-11', updated_at: ts() });
    const wantAllFin = new Set(['mensajes.recibir', 'usuarios.ver']);
    PRIV.toggle(wantAllFin, 'finanzas.usar', true, { children: true, role: 'operador' });
    await createUserAs(admin, mkUser('u-rtf', 'Operador con todo Finanzas', 'operador', { privilegios: PRIV.toOverrides('operador', wantAllFin) }), 'PRTF1');
    const resAllFin = await loginAs('PRTF1');
    await allowed('residentes: un operador con todo el Sistema Financiero si edita el DPI', () => updateDoc(xref(resAllFin, 'res-t6'), { dpi: '222', notes: 'n', updated_at: ts() }));
    await denied('residentes: ese operador NO finiquita si no se le marco', () => updateDoc(xref(resAllFin, 'res-t6'), { status: 'closed', closedAt: ts(), closeReason: 'Mudanza', closeNotes: '', updated_at: ts() }));
    await denied('residentes: ese operador NO elimina si no se le marco', () => updateDoc(xref(resAllFin, 'res-t6'), { deleted: true, updated_at: ts() }));
    const wantMarked = new Set(wantAllFin);
    ['finanzas.residentes_finiquitar', 'finanzas.residentes_eliminar'].forEach((k) => PRIV.toggle(wantMarked, k, true));
    await createUserAs(admin, mkUser('u-rtm', 'Operador con finiquitar y eliminar marcados', 'operador', { privilegios: PRIV.toOverrides('operador', wantMarked) }), 'PRTM1');
    const resMarked = await loginAs('PRTM1');
    await allowed('residentes: al operador al que se le marco si finiquita', () => updateDoc(xref(resMarked, 'res-t7'), { status: 'closed', closedAt: ts(), closeReason: 'Mudanza', closeNotes: '', updated_at: ts() }));
    await allowed('residentes: y si elimina', () => updateDoc(xref(resMarked, 'res-t8'), { deleted: true, updated_at: ts() }));
    await allowed('residentes: el administrador (sin marcar nada) finiquita', () => updateDoc(xref(admin, 'res-t9'), { status: 'closed', closedAt: ts(), closeReason: 'Venta', closeNotes: '', updated_at: ts() }));
    await allowed('residentes: el administrador reactiva', () => updateDoc(xref(admin, 'res-t9'), { status: 'active', reactivatedAt: ts(), feeFrom: '2026-12', updated_at: ts() }));
    await createUserAs(admin, mkUser('u-adm9', 'Admin sin finiquitar ni eliminar', 'admin', { privilegios: { 'finanzas.residentes_finiquitar': false, 'finanzas.residentes_eliminar': false } }), 'PA090');
    const adm9 = await loginAs('PA090');
    await denied('residentes: un administrador al que se le quitaron no finiquita', () => updateDoc(xref(adm9, 'res-t9'), { status: 'closed', closedAt: ts(), closeReason: 'Venta', closeNotes: '', updated_at: ts() }));
    await denied('residentes: ni elimina', () => updateDoc(xref(adm9, 'res-t9'), { deleted: true, updated_at: ts() }));
    await allowed('residentes: pero conserva editar', () => updateDoc(xref(adm9, 'res-t9'), { dpi: '333', notes: 'n', updated_at: ts() }));

    // Descuento de mora (pedido del dueno, 2026-11-18): no es dinero; lo trae el administrador y a cualquier otro usuario hay
    // que marcarselo. Lleva residente, cuotas, motivo y quien lo hizo (su propia cuenta)
    const md = (c, id, extra = {}) => ({ id, date: ts(), type: 'mora_discount', amount: 15, resiId: 'u-ana', moraItems: [{ id: 'fin-ch-2', period: '2030-01', amount: 15 }], reason: 'Acuerdo de pago', byId: c.auth.currentUser.uid, byName: 'Prueba', before: { total: 115, mora: 15 }, after: { total: 100, mora: 0 }, created_at: ts(), updated_at: ts(), ...extra });
    await allowed('mora: el administrador (sin marcar nada) descuenta mora', () => setDoc(mref(admin, 'md-adm'), md(admin, 'md-adm')));
    await denied('mora: no puede poner a otra persona como quien lo hizo', () => setDoc(mref(admin, 'md-otro'), md(admin, 'md-otro', { byId: 'u-ana' })));
    await denied('mora: sin motivo (o con menos de 3 letras) se rechaza', () => setDoc(mref(admin, 'md-sinmotivo'), md(admin, 'md-sinmotivo', { reason: 'ok' })));
    await denied('mora: sin cuotas se rechaza', () => setDoc(mref(admin, 'md-sincuotas'), md(admin, 'md-sincuotas', { moraItems: [] })));
    await denied('mora: sin residente se rechaza', () => setDoc(mref(admin, 'md-sinres'), md(admin, 'md-sinres', { resiId: '' })));
    await denied('mora: en cero se rechaza', () => setDoc(mref(admin, 'md-cero'), md(admin, 'md-cero', { amount: 0 })));
    await denied('mora: un operador con todo el Sistema Financiero NO descuenta mora si no se le marco', () => setDoc(mref(resAllFin, 'md-op'), md(resAllFin, 'md-op')));
    await denied('mora: el cajero (registra pagos) tampoco', () => setDoc(mref(cajero, 'md-caj'), md(cajero, 'md-caj')));
    const moraOp = await opWith('u-mds', 'PMDS1', 'Descuenta mora', ['finanzas.mora_descontar']);
    await allowed('mora: al operador al que se le marco si descuenta', () => setDoc(mref(moraOp, 'md-op2'), md(moraOp, 'md-op2')));
    await denied('mora: el cajero no anula un descuento', () => updateDoc(mref(cajero, 'md-adm'), annul()));
    await allowed('mora: quien descuenta mora lo anula (queda con su motivo)', () => updateDoc(mref(moraOp, 'md-adm'), annul()));
    await createUserAs(admin, mkUser('u-adm12', 'Admin sin descontar mora', 'admin', { privilegios: { 'finanzas.mora_descontar': false } }), 'PA120');
    const adm12 = await loginAs('PA120');
    await denied('mora: un administrador al que se le quito no descuenta', () => setDoc(mref(adm12, 'md-adm12'), md(adm12, 'md-adm12')));
    await allowed('mora: pero sigue registrando pagos', () => setDoc(mref(adm12, 'adm12-in'), mv('adm12-in', { type: 'income' })));
    // Actualizar saldo (pedido del usuario el 2026-11-27): un ajuste que baja lo que debe (pago que no es dinero) o lo sube
    // (cargo especial), con su privilegio (lo trae el administrador), motivo, imagen de respaldo guardada antes y quien lo hizo
    {
        const IMG = 'data:image/jpeg;base64,' + 'A'.repeat(400);
        const resp = (c, id, extra = {}) => ({ id, resiId: 'u-ana', image: IMG, mime: 'image/jpeg', width: 10, height: 10, name: 'hoja.jpg', byId: c.auth.currentUser.uid, byName: 'Prueba', createdAt: serverTimestamp(), ...extra });
        const rsref = (c, id) => rref(c, 'finanzas_respaldos', id);
        const adj = (c, id, extra = {}) => mv(id, { type: 'income', amount: 492.22, concept: 'Ajuste de saldo: baja lo que debe', saldoAjuste: true, reason: 'Saldo segun la hoja de la administracion anterior', respaldoIds: ['rsp-1'], byId: c.auth.currentUser.uid, byName: 'Prueba', before: { net: -992.22 }, after: { net: -500 }, ...extra });
        await allowed('saldo: el administrador guarda la imagen de respaldo', () => setDoc(rsref(admin, 'rsp-1'), resp(admin, 'rsp-1')));
        await denied('saldo: una imagen de respaldo no se cambia', () => updateDoc(rsref(admin, 'rsp-1'), { name: 'otra.jpg' }));
        await denied('saldo: ni se borra', () => deleteDoc(rsref(admin, 'rsp-1')));
        await denied('saldo: un respaldo que no es imagen se rechaza', () => setDoc(rsref(admin, 'rsp-x'), resp(admin, 'rsp-x', { mime: 'text/html' })));
        await denied('saldo: ni a nombre de otra persona', () => setDoc(rsref(admin, 'rsp-y'), resp(admin, 'rsp-y', { byId: 'u-ana' })));
        await denied('saldo: el cajero no guarda respaldos', () => setDoc(rsref(cajero, 'rsp-c'), resp(cajero, 'rsp-c')));
        await allowed('saldo: quien lee las finanzas ve el respaldo', () => getDoc(rsref(cajero, 'rsp-1')));
        await denied('saldo: un vecino no ve el respaldo', () => getDoc(rsref(ana, 'rsp-1')));
        await allowed('saldo: el administrador (sin marcar nada) baja lo que debe un residente', () => setDoc(mref(admin, 'aj-1'), adj(admin, 'aj-1')));
        await allowed('saldo: y lo sube (un cargo especial)', () => setDoc(mref(admin, 'aj-2'), adj(admin, 'aj-2', { type: 'charge', kind: 'extra', concept: 'Ajuste de saldo: sube lo que debe' })));
        await denied('saldo: sin motivo de 10 letras se rechaza', () => setDoc(mref(admin, 'aj-3'), adj(admin, 'aj-3', { reason: 'Corregir' })));
        await denied('saldo: sin respaldo se rechaza', () => setDoc(mref(admin, 'aj-4'), adj(admin, 'aj-4', { respaldoIds: [] })));
        await denied('saldo: con un respaldo que no existe se rechaza', () => setDoc(mref(admin, 'aj-5'), adj(admin, 'aj-5', { respaldoIds: ['no-existe'] })));
        await denied('saldo: con el respaldo de otro residente se rechaza', () => setDoc(mref(admin, 'aj-6'), adj(admin, 'aj-6', { resiId: 'u-maria' })));
        await denied('saldo: a nombre de otra persona se rechaza', () => setDoc(mref(admin, 'aj-7'), adj(admin, 'aj-7', { byId: 'u-ana' })));
        await denied('saldo: antedatado (otra fecha que la de hoy) se rechaza', () => setDoc(mref(admin, 'aj-8'), adj(admin, 'aj-8', { date: '2025-01-15T12:00:00.000Z' })));
        await denied('saldo: como cuota (no cargo especial) se rechaza', () => setDoc(mref(admin, 'aj-9'), adj(admin, 'aj-9', { type: 'charge', kind: 'fee', period: '2026-10' })));
        await denied('saldo: el cajero (registra pagos) no ajusta saldos', () => setDoc(mref(cajero, 'aj-c'), adj(cajero, 'aj-c')));
        await denied('saldo: quien descuenta mora tampoco', () => setDoc(mref(moraOp, 'aj-m'), adj(moraOp, 'aj-m')));
        const sajOp = await opWith('u-saj', 'PSAJ1', 'Ajusta saldos', ['finanzas.saldos_ajustar']);
        await allowed('saldo: al operador al que se le marco si guarda el respaldo', () => setDoc(rsref(sajOp, 'rsp-2'), resp(sajOp, 'rsp-2')));
        await allowed('saldo: y ajusta el saldo', () => setDoc(mref(sajOp, 'aj-op'), adj(sajOp, 'aj-op', { respaldoIds: ['rsp-2'] })));
        await denied('saldo: el cajero no anula un ajuste (aunque anule pagos)', () => updateDoc(mref(cajero, 'aj-1'), annul()));
        const anulaPagos = await opWith('u-anp', 'PANP1', 'Anula pagos y cargos', ['finanzas.pagos_anular', 'finanzas.cargos_anular', 'finanzas.deshacer']);
        await denied('saldo: quien anula pagos, cargos y deshace tampoco (es un ajuste)', () => updateDoc(mref(anulaPagos, 'aj-2'), annul()));
        await allowed('saldo: quien ajusta saldos lo anula (queda con su motivo)', () => updateDoc(mref(sajOp, 'aj-1'), annul()));
        await createUserAs(admin, mkUser('u-adm13', 'Admin sin ajustar saldos', 'admin', { privilegios: { 'finanzas.saldos_ajustar': false } }), 'PA130');
        const adm13 = await loginAs('PA130');
        await denied('saldo: un administrador al que se le quito no ajusta saldos', () => setDoc(mref(adm13, 'aj-a13'), adj(adm13, 'aj-a13')));
        await denied('saldo: ni guarda respaldos', () => setDoc(rsref(adm13, 'rsp-a13'), resp(adm13, 'rsp-a13')));
        await denied('saldo: un pago marcado como ajuste no pasa por el camino de los pagos', () => setDoc(mref(cajero, 'aj-cp'), mv('aj-cp', { type: 'income', saldoAjuste: true })));
    }
    // Registro de intentos y control de recibos (2026-12-09): cada pago o gasto que se registra deja anotado, aparte del
    // movimiento, lo que se intento guardar; un numero de recibo sin movimiento se marca revisado con una nota. Solo se agrega.
    {
        const iref = (c, id) => rref(c, 'finanzas_intentos', id);
        const now = new Date().toISOString();
        const tryDoc = (c, id, extra = {}) => ({ id, kind: 'intento', type: 'income', amount: 350, resiId: 'u-ana', receiptNum: 'AN0042', docNum: 'B-900', concept: 'Cuota - Diciembre 2026', date: now, at: now, byId: c.auth.currentUser.uid, byName: 'Prueba', serverAt: serverTimestamp(), ...extra });
        const revDoc = (c, n, extra = {}) => ({ id: 'rev_' + n, kind: 'revision', n, note: 'Se volvio a registrar con el recibo 43', at: now, byId: c.auth.currentUser.uid, byName: 'Prueba', serverAt: serverTimestamp(), ...extra });
        await allowed('intentos: quien registra pagos anota lo que intento guardar', () => setDoc(iref(cajero, 'int-1'), tryDoc(cajero, 'int-1')));
        await allowed('intentos: tambien el de un gasto (sin residente)', () => setDoc(iref(admin, 'int-2'), tryDoc(admin, 'int-2', { type: 'expense', resiId: '', receiptNum: 'EG0043', concept: 'Jardineria' })));
        await denied('intentos: no se cambia', () => updateDoc(iref(cajero, 'int-1'), { amount: 1 }));
        await denied('intentos: no se vuelve a escribir encima', () => setDoc(iref(cajero, 'int-1'), tryDoc(cajero, 'int-1', { amount: 1 })));
        await denied('intentos: no se borra (ni el administrador)', () => deleteDoc(iref(admin, 'int-1')));
        await denied('intentos: a nombre de otra persona se rechaza', () => setDoc(iref(cajero, 'int-3'), tryDoc(cajero, 'int-3', { byId: 'u-ana' })));
        await denied('intentos: con una hora que no es la del servidor se rechaza', () => setDoc(iref(cajero, 'int-4'), tryDoc(cajero, 'int-4', { serverAt: new Date('2026-01-01T00:00:00Z') })));
        await denied('intentos: con un campo de mas (la foto) se rechaza', () => setDoc(iref(cajero, 'int-5'), tryDoc(cajero, 'int-5', { receiptImg: 'data:image/jpeg;base64,AAAA' })));
        await denied('intentos: un monto en cero o como texto se rechaza', async () => { await setDoc(iref(cajero, 'int-6'), tryDoc(cajero, 'int-6', { amount: '350' })); });
        await denied('intentos: otro tipo que no es pago ni gasto se rechaza', () => setDoc(iref(cajero, 'int-7'), tryDoc(cajero, 'int-7', { type: 'charge' })));
        await denied('intentos: con otro id que el del documento se rechaza', () => setDoc(iref(cajero, 'int-8'), tryDoc(cajero, 'otro')));
        await denied('intentos: un vecino no anota ni lee', async () => { await setDoc(iref(ana, 'int-9'), tryDoc(ana, 'int-9')); });
        await denied('intentos: un vecino no los lee', () => getDoc(iref(ana, 'int-1')));
        await allowed('intentos: quien lee las finanzas los lee todos', () => getDocs(rcol(cajero, 'finanzas_intentos')));
        await allowed('intentos: el auditor tambien (solo lectura)', () => getDocs(rcol(auditor, 'finanzas_intentos')));
        await denied('intentos: el auditor no anota', () => setDoc(iref(auditor, 'int-a'), tryDoc(auditor, 'int-a')));
        await denied('revision: el cajero (no anula pagos) no marca un recibo como revisado', () => setDoc(iref(cajero, 'rev_42'), revDoc(cajero, 42)));
        await allowed('revision: quien anula pagos lo marca revisado con su nota', () => setDoc(iref(anulaPagos, 'rev_42'), revDoc(anulaPagos, 42)));
        await denied('revision: no se cambia ni se vuelve a marcar', () => setDoc(iref(anulaPagos, 'rev_42'), revDoc(anulaPagos, 42, { note: 'Otra nota distinta' })));
        await denied('revision: sin nota (menos de 5 letras) se rechaza', () => setDoc(iref(anulaPagos, 'rev_43'), revDoc(anulaPagos, 43, { note: 'ok' })));
        await denied('revision: el id debe ser el del numero', () => setDoc(iref(anulaPagos, 'rev_44'), revDoc(anulaPagos, 45, { id: 'rev_44' })));
        await denied('revision: un numero que no es entero positivo se rechaza', () => setDoc(iref(anulaPagos, 'rev_0'), revDoc(anulaPagos, 0)));
        await allowed('revision: el administrador (anula pagos por su rol) tambien', () => setDoc(iref(admin, 'rev_50'), revDoc(admin, 50)));
        await allowed('intentos: el Master tambien deja anotado lo que registra', () => setDoc(iref(master, 'int-m'), tryDoc(master, 'int-m')));
        await denied('intentos: ni el Master lo cambia o lo borra', async () => { await updateDoc(iref(master, 'int-m'), { amount: 2 }); });
        await denied('intentos: ni el Master lo borra', () => deleteDoc(iref(master, 'int-1')));
        const kinds = (await getDocs(rcol(admin, 'finanzas_intentos'))).docs.map((d) => d.id + ':' + d.data().kind).sort();
        record('intentos: en la base quedan los tres intentos y las dos revisiones, con la hora del servidor', JSON.stringify(kinds) === JSON.stringify(['int-1:intento', 'int-2:intento', 'int-m:intento', 'rev_42:revision', 'rev_50:revision']) && !!(await getDoc(iref(admin, 'int-1'))).data().serverAt.toMillis, JSON.stringify(kinds));
    }
    // Carga de saldos de otro sistema (La Perla, 2026-11-20): la mora al corte, la mora exonerada y el saldo a favor inicial
    // (que no sale en caja) solo los pone una carga por script; desde el navegador nadie, ni el administrador
    const cutFee = (id, extra) => mv(id, { type: 'charge', kind: 'fee', period: '2026-10', manual: true, ...extra });
    await denied('carga de saldos: el administrador no crea una cuota con mora al corte', () => setDoc(mref(admin, 'cut-1'), cutFee('cut-1', { moraOpening: 50, moraOpeningAt: '2026-11-09' })));
    await denied('carga de saldos: ni con solo la fecha del corte', () => setDoc(mref(admin, 'cut-2'), cutFee('cut-2', { moraOpeningAt: '2026-11-09' })));
    await denied('carga de saldos: ni una cuota con la mora exonerada', () => setDoc(mref(admin, 'cut-3'), cutFee('cut-3', { moraExempt: true })));
    await denied('carga de saldos: ni un pago marcado como saldo a favor inicial (no saldria en caja)', () => setDoc(mref(admin, 'cut-4'), mv('cut-4', { type: 'income', openingCredit: true })));
    await allowed('carga de saldos: la misma cuota sin esas marcas si', () => setDoc(mref(admin, 'cut-5'), cutFee('cut-5')));
    await denied('carga de saldos: y no se le agregan despues', () => updateDoc(mref(admin, 'cut-5'), { moraOpening: 50, moraOpeningAt: '2026-11-09', updated_at: ts() }));
    const resCr = await opWith('u-rcr', 'PRCR1', 'Registra residentes', ['finanzas.residentes_crear']);
    await allowed('residentes: crear registra los datos financieros de uno nuevo', () => setDoc(xref(resCr, 'res-t5'), { id: 'res-t5', dpi: '555', notes: '', feeFrom: '2026-11', updated_at: ts() }));
    await denied('residentes: crear no edita a uno existente', () => updateDoc(xref(resCr, 'res-t4'), { dpi: '9', updated_at: ts() }));

    // ───── Presupuesto anual y mensual (pedido del usuario, 2026-11-30): una linea por categoria y año con sus 12 meses
    console.log('\nPresupuesto');
    const budYear = new Date().getFullYear();
    const budUid = admin.auth.currentUser.uid;
    const budRef = (c, id) => rref(c, 'finanzas_presupuestos', id);
    const budMonths = (n) => Array.from({ length: 12 }, () => n);
    const budLine = (key, extra) => ({ id: `${budYear}_${key}`, year: budYear, key, name: 'Energía eléctrica', months: budMonths(100), active: true, created_at: ts(), updated_at: ts(), created_by: budUid, created_by_name: 'Admin', updated_by: budUid, updated_by_name: 'Admin', ...(extra || {}) });
    await allowed('presupuesto: el admin crea una linea (categoria, año y 12 meses)', () => setDoc(budRef(admin, `${budYear}_energia`), budLine('energia')));
    await denied('presupuesto: el id tiene que ser año y clave', () => setDoc(budRef(admin, `${budYear}_otra`), budLine('energia')));
    await denied('presupuesto: un año fuera de rango es rechazado', () => setDoc(budRef(admin, '1999_agua'), budLine('agua', { id: '1999_agua', year: 1999 })));
    await denied('presupuesto: la clave no lleva mayusculas ni espacios', () => setDoc(budRef(admin, `${budYear}_Agua potable`), budLine('Agua potable')));
    await denied('presupuesto: 11 meses no son un año', () => setDoc(budRef(admin, `${budYear}_agua`), budLine('agua', { months: budMonths(10).slice(0, 11) })));
    await denied('presupuesto: 13 meses tampoco', () => setDoc(budRef(admin, `${budYear}_agua`), budLine('agua', { months: budMonths(10).concat([5]) })));
    await denied('presupuesto: un mes negativo es rechazado', () => setDoc(budRef(admin, `${budYear}_agua`), budLine('agua', { months: budMonths(10).map((v, i) => (i === 7 ? -1 : v)) })));
    await denied('presupuesto: un mes como texto es rechazado', () => setDoc(budRef(admin, `${budYear}_agua`), budLine('agua', { months: budMonths(10).map((v, i) => (i === 11 ? '10' : v)) })));
    await denied('presupuesto: el ultimo mes tambien se revisa (monto absurdo)', () => setDoc(budRef(admin, `${budYear}_agua`), budLine('agua', { months: budMonths(10).map((v, i) => (i === 11 ? 1e12 : v)) })));
    await denied('presupuesto: sin nombre es rechazada', () => setDoc(budRef(admin, `${budYear}_agua`), budLine('agua', { name: '' })));
    await denied('presupuesto: no trae campos de mas (p. ej. un gastado guardado)', () => setDoc(budRef(admin, `${budYear}_agua`), budLine('agua', { spent: 99 })));
    await denied('presupuesto: queda a nombre de quien la crea', () => setDoc(budRef(admin, `${budYear}_agua`), budLine('agua', { created_by: 'u-otro' })));
    await allowed('presupuesto: el admin crea otra linea (Agua potable)', () => setDoc(budRef(admin, `${budYear}_agua`), budLine('agua', { name: 'Agua potable', months: budMonths(250) })));
    await allowed('presupuesto: el admin cambia los meses y el nombre de una linea', () => updateDoc(budRef(admin, `${budYear}_energia`), { months: budMonths(120), name: 'Pago de energía eléctrica', updated_at: ts(), updated_by: budUid, updated_by_name: 'Admin' }));
    await denied('presupuesto: el año de una linea no se cambia', () => updateDoc(budRef(admin, `${budYear}_energia`), { year: budYear + 1, updated_at: ts(), updated_by: budUid }));
    await denied('presupuesto: la clave de una linea no se cambia', () => updateDoc(budRef(admin, `${budYear}_energia`), { key: 'luz', updated_at: ts(), updated_by: budUid }));
    await denied('presupuesto: el cambio queda a nombre de quien lo hace', () => updateDoc(budRef(admin, `${budYear}_energia`), { months: budMonths(130), updated_at: ts(), updated_by: 'u-otro' }));
    await denied('presupuesto: un cambio no rompe los 12 meses', () => updateDoc(budRef(admin, `${budYear}_energia`), { months: budMonths(130).slice(0, 6), updated_at: ts(), updated_by: budUid }));
    await allowed('presupuesto: quitar una linea la deja sin uso', () => updateDoc(budRef(admin, `${budYear}_agua`), { active: false, updated_at: ts(), updated_by: budUid, updated_by_name: 'Admin' }));
    await allowed('presupuesto: y se puede volver a usar', () => updateDoc(budRef(admin, `${budYear}_agua`), { active: true, updated_at: ts(), updated_by: budUid, updated_by_name: 'Admin' }));
    await denied('presupuesto: una linea no se borra', () => deleteDoc(budRef(admin, `${budYear}_agua`)));
    await allowed('presupuesto: el auditor lo lee', () => getDocs(collection(auditor.db, `condominios/${A}/finanzas_presupuestos`)));
    await denied('presupuesto: el auditor no lo escribe', () => setDoc(budRef(auditor, `${budYear}_gas`), budLine('gas', { created_by: auditor.auth.currentUser.uid })));
    await denied('presupuesto: el guardia no lo lee', () => getDocs(collection(guard.db, `condominios/${A}/finanzas_presupuestos`)));
    await denied('presupuesto: el vecino no lo lee', () => getDocs(collection(ana.db, `condominios/${A}/finanzas_presupuestos`)));
    await denied('presupuesto: el admin de otro condominio no lo lee', () => getDocs(collection(luciaFin.db, `condominios/${A}/finanzas_presupuestos`)));
    await denied('presupuesto: el master lo lee pero no lo escribe', () => setDoc(budRef(master, `${budYear}_gas`), budLine('gas')));
    // Quien registra pagos o solo ve el presupuesto NO lo cambia; quien tiene "Definir el presupuesto" marcado a mano si
    const budViewer = await opWith('u-bver', 'PBVE1', 'Ve el presupuesto', ['finanzas.presupuesto_ver']);
    await allowed('presupuesto: quien solo lo ve, lo lee', () => getDocs(collection(budViewer.db, `condominios/${A}/finanzas_presupuestos`)));
    await denied('presupuesto: quien solo lo ve, no lo escribe', () => setDoc(budRef(budViewer, `${budYear}_gas`), budLine('gas', { created_by: budViewer.auth.currentUser.uid })));
    await denied('presupuesto: el cajero (pagos) no lo escribe', () => setDoc(budRef(cajero, `${budYear}_gas`), budLine('gas', { created_by: cajero.auth.currentUser.uid })));
    const budEditor = await opWith('u-bed', 'PBED1', 'Define el presupuesto', ['finanzas.presupuesto_editar']);
    await allowed('presupuesto: quien tiene "definir el presupuesto" marcado crea una linea', () => setDoc(budRef(budEditor, `${budYear}_gas`), budLine('gas', { name: 'Gas', created_by: budEditor.auth.currentUser.uid, updated_by: budEditor.auth.currentUser.uid })));
    await allowed('presupuesto: y la cambia', () => updateDoc(budRef(budEditor, `${budYear}_gas`), { months: budMonths(60), updated_at: ts(), updated_by: budEditor.auth.currentUser.uid }));
    await denied('presupuesto: pero no la borra', () => deleteDoc(budRef(budEditor, `${budYear}_gas`)));
    await waitFor('la bitacora anota las lineas del presupuesto (crear, cambiar y quitar)', async () => {
        const snap = await getDocs(collection(admin.db, `condominios/${A}/bitacora`));
        const entries = snap.docs.map((d) => d.data()).filter((e) => e.collection === 'finanzas_presupuestos');
        return entries.some((e) => e.docId === `${budYear}_energia` && e.action === 'crear')
            && entries.some((e) => e.docId === `${budYear}_energia` && e.action === 'cambiar')
            && entries.some((e) => e.docId === `${budYear}_gas` && e.action === 'crear');
    });

    // ───── Privilegios de gerente (pedido del dueno, 2026-11-18): eliminar residentes, cambiar la fecha de un pago, modificar
    // saldos, cambiar nombres, anular pagos y egresos y ver claves. Solo los tiene a quien se le marcan (el administrador los trae)
    console.log('\nPrivilegios de gerente');
    const daysAgo = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();
    // La fecha del pago es la de su registro (created_at, con 10 minutos de margen), salvo con "cambiar la fecha"
    await denied('gerente: el cajero no registra un pago con fecha de hace 3 dias', () => setDoc(mref(cajero, 'caj-atras'), mv('caj-atras', { type: 'income', date: daysAgo(3) })));
    await denied('gerente: ni cambiando tambien la fecha de registro a hace 10 dias', () => setDoc(mref(cajero, 'caj-atras2'), mv('caj-atras2', { type: 'income', date: daysAgo(10), created_at: daysAgo(10), updated_at: daysAgo(10) })));
    await denied('gerente: ni un pago sin fecha de registro', () => setDoc(mref(cajero, 'caj-sinreg'), { id: 'caj-sinreg', type: 'income', amount: 100, concept: 'Prueba', resiId: 'u-ana', date: ts() }));
    await allowed('gerente: el cajero si registra el pago de hoy (unos minutos de diferencia con su registro)', () => setDoc(mref(cajero, 'caj-hoy'), mv('caj-hoy', { type: 'income', date: new Date(Date.now() - 5 * 60 * 1000).toISOString() })));
    await allowed('gerente: un equipo que tuvo el pago pendiente 3 dias lo sube con su fecha de registro', () => setDoc(mref(cajero, 'caj-pend'), mv('caj-pend', { type: 'income', date: daysAgo(3), created_at: daysAgo(3), updated_at: daysAgo(3) })));
    await allowed('gerente: el administrador registra un pago con fecha de hace 3 dias', () => setDoc(mref(admin, 'adm-atras'), mv('adm-atras', { type: 'income', date: daysAgo(3) })));
    const fechador = await opWith('u-fec', 'PFEC1', 'Cambia la fecha de pagos', ['finanzas.pagos_fecha']);
    await allowed('gerente: a quien se le marco "cambiar la fecha" registra un pago de hace 3 dias', () => setDoc(mref(fechador, 'fec-atras'), mv('fec-atras', { type: 'income', date: daysAgo(3) })));
    // El nombre de un residente
    const editorUs = await opWith('u-edn', 'PEDN1', 'Edita usuarios', ['usuarios.editar']);
    await allowed('gerente: quien edita usuarios cambia el telefono de un vecino', () => updateDoc(uref(editorUs, 'u-v1'), { phone: '5555-1212', updatedAt: ts() }));
    await denied('gerente: pero no su nombre', () => updateDoc(uref(editorUs, 'u-v1'), { name: 'Vecino Renombrado', updatedAt: ts() }));
    const renombra = await opWith('u-ren', 'PREN1', 'Cambia nombres', ['usuarios.vecinos_nombre']);
    await allowed('gerente: a quien se le marco "cambiar el nombre de los residentes" si lo cambia', () => updateDoc(uref(renombra, 'u-v1'), { name: 'Vecino Renombrado', updatedAt: ts() }));
    await allowed('gerente: el administrador cambia el nombre de un vecino', () => updateDoc(uref(admin, 'u-v1'), { name: 'Vecino de la secretaria', updatedAt: ts() }));
    await allowed('gerente: el nombre de un guardia no es de un residente: basta editar usuarios', async () => {
        await createUserAs(admin, mkUser('u-gnm', 'Guardia Nombre', 'policia'), 'PGNM1');
        await updateDoc(uref(editorUs, 'u-gnm'), { name: 'Guardia Renombrado', updatedAt: ts() });
    });
    // Edicion LIMITADA de residentes (finanzas.residentes_editar_limitado, 2026-12-11): solo el NIT, el tipo, el Airbnb y el telefono
    const limitado = await opWith('u-lim', 'PLIM1', 'Edicion limitada', ['finanzas.residentes_editar_limitado']);
    await allowed('edicion limitada: cambia el NIT (con su ownerGroup), si es lote o casa y el Airbnb con su encargado', () => updateDoc(xref(limitado, 'res-t1'), { nit: '1234567K', ownerGroup: 'nit:1234567K', unitType: 'casa', airbnb: true, airbnbHost: 'Encargado', airbnbPhone: '5555 0000', updated_at: ts() }));
    await allowed('edicion limitada: cambia el telefono de un vecino', () => updateDoc(uref(limitado, 'u-v1'), { phone: '5555-3434', updatedAt: ts() }));
    await denied('edicion limitada: no cambia el DPI', () => updateDoc(xref(limitado, 'res-t1'), { dpi: '999', updated_at: ts() }));
    await denied('edicion limitada: ni las observaciones', () => updateDoc(xref(limitado, 'res-t1'), { notes: 'cambiado', updated_at: ts() }));
    await denied('edicion limitada: ni el agua del lote', () => updateDoc(xref(limitado, 'res-t1'), { waterUnits: 1, updated_at: ts() }));
    await denied('edicion limitada: ni el nombre del propietario ni su direccion', () => updateDoc(xref(limitado, 'res-t1'), { propietario: 'Otro', direccion: 'Zona 1', updated_at: ts() }));
    await denied('edicion limitada: ni el NIT junto con el DPI', () => updateDoc(xref(limitado, 'res-t1'), { nit: '111', ownerGroup: 'nit:111', dpi: '1', updated_at: ts() }));
    await denied('edicion limitada: ni junta los lotes de otro dueno (ownerGroup que no es el de su NIT)', () => updateDoc(xref(limitado, 'res-t1'), { nit: '123', ownerGroup: 'nit:999', updated_at: ts() }));
    await denied('edicion limitada: ni un tipo de propiedad que no existe', () => updateDoc(xref(limitado, 'res-t1'), { unitType: 'edificio', updated_at: ts() }));
    await denied('edicion limitada: ni finiquita', () => updateDoc(xref(limitado, 'res-t1'), { status: 'closed', closedAt: ts(), updated_at: ts() }));
    await denied('edicion limitada: no cambia el nombre de un vecino', () => updateDoc(uref(limitado, 'u-v1'), { name: 'Otro Nombre', updatedAt: ts() }));
    await denied('edicion limitada: ni su casa o lote', () => updateDoc(uref(limitado, 'u-v1'), { casa: 'Casa 99', updatedAt: ts() }));
    await denied('edicion limitada: ni su correo', () => updateDoc(uref(limitado, 'u-v1'), { email: 'otro@correo.com', updatedAt: ts() }));
    await denied('edicion limitada: ni su fase', () => updateDoc(uref(limitado, 'u-v1'), { fase: '9', updatedAt: ts() }));
    await denied('edicion limitada: ni el telefono junto con otro dato', () => updateDoc(uref(limitado, 'u-v1'), { phone: '5555-0001', casa: 'Casa 98', updatedAt: ts() }));
    await denied('edicion limitada: ni el telefono de un guardia (no es residente)', () => updateDoc(uref(limitado, 'u-gnm'), { phone: '5555-0002', updatedAt: ts() }));
    const soloVe = await opWith('u-nolim', 'PNOL1', 'Solo ve residentes', ['finanzas.residentes_ver']);
    await denied('sin la edicion limitada (solo ver residentes) no cambia el NIT', () => updateDoc(xref(soloVe, 'res-t2'), { nit: '555', ownerGroup: 'nit:555', updated_at: ts() }));
    await denied('sin la edicion limitada no cambia el telefono de un vecino', () => updateDoc(uref(soloVe, 'u-v1'), { phone: '5555-0003', updatedAt: ts() }));
    // Modificar saldos: un operador con TODO el Sistema Financiero no crea cargos ni anula sin que se le marque
    const oldIso = '2026-01-01T10:00:00.000Z';
    for (const d of [mv('ger-ch', { type: 'charge', kind: 'extra', created_at: oldIso, updated_at: oldIso }), mv('ger-in', { type: 'income', receiptNum: 'G-1', date: oldIso, created_at: oldIso, updated_at: oldIso }), mv('ger-eg', { type: 'expense', resiId: null, created_at: oldIso, updated_at: oldIso })]) await setDoc(mref(admin, d.id), d);
    await denied('gerente: un operador con todo el Sistema Financiero no crea cargos sin "Modificar saldos"', () => setDoc(mref(resAllFin, 'rtf-ch'), mv('rtf-ch', { type: 'charge', kind: 'extra' })));
    await denied('gerente: ni anula un cargo', () => updateDoc(mref(resAllFin, 'ger-ch'), annul()));
    await denied('gerente: ni anula un pago', () => updateDoc(mref(resAllFin, 'ger-in'), annul()));
    await denied('gerente: ni anula un egreso', () => updateDoc(mref(resAllFin, 'ger-eg'), annul()));
    await denied('gerente: ni registra un pago con otra fecha', () => setDoc(mref(resAllFin, 'rtf-atras'), mv('rtf-atras', { type: 'income', date: daysAgo(2) })));
    await allowed('gerente: pero registra pagos y egresos', async () => {
        await setDoc(mref(resAllFin, 'rtf-in'), mv('rtf-in', { type: 'income' }));
        await setDoc(mref(resAllFin, 'rtf-eg'), mv('rtf-eg', { type: 'expense', resiId: null }));
    });
    await denied('gerente: y la Cuota del mes tampoco, hasta que se la marquen (optIn desde el 2026-12-08)', () => setDoc(mref(resAllFin, 'fee_u-ana_2032-01'), mv('fee_u-ana_2032-01', { type: 'charge', kind: 'fee', period: '2032-01', manual: true, auto: false })));
    const gerente = await opWith('u-ger', 'PGER1', 'Gerente', ['finanzas.cargos_crear', 'finanzas.cargos_anular', 'finanzas.pagos_anular', 'finanzas.egresos_anular']);
    await allowed('gerente: con "Modificar saldos" marcado crea un cargo', () => setDoc(mref(gerente, 'ger-ch2'), mv('ger-ch2', { type: 'charge', kind: 'extra' })));
    await allowed('gerente: y anula un cargo, un pago y un egreso', async () => {
        await updateDoc(mref(gerente, 'ger-ch'), annul());
        await updateDoc(mref(gerente, 'ger-in'), annul());
        await updateDoc(mref(gerente, 'ger-eg'), annul());
    });
    await createUserAs(admin, mkUser('u-adm10', 'Admin sin modificar saldos', 'admin', { privilegios: { 'finanzas.saldos_modificar': false, 'finanzas.pagos_fecha': false } }), 'PA100');
    const adm10 = await loginAs('PA100');
    await denied('gerente: un administrador al que se le quito "Modificar saldos" no crea cargos', () => setDoc(mref(adm10, 'adm10-ch'), mv('adm10-ch', { type: 'charge', kind: 'extra' })));
    await denied('gerente: ni registra un pago con otra fecha si se le quito "cambiar la fecha"', () => setDoc(mref(adm10, 'adm10-atras'), mv('adm10-atras', { type: 'income', date: daysAgo(3) })));
    await allowed('gerente: pero conserva registrar pagos', () => setDoc(mref(adm10, 'adm10-in'), mv('adm10-in', { type: 'income' })));

    // Un administrador con una accion quitada conserva todo lo demas
    await allowed('admin: crea un administrador sin "anular pagos"', () => createUserAs(admin, mkUser('u-adm5', 'Admin sin anular', 'admin', { privilegios: { 'finanzas.pagos_anular': false } }), 'PA050'));
    const adm5 = await loginAs('PA050');
    await denied('admin sin "anular pagos" no anula un pago viejo (aunque tenga "deshacer")', () => updateDoc(mref(adm5, 'fin-in-old'), annul()));
    await denied('ni deshace un pago que acaba de registrar (deshacer ya no anula pagos)', () => updateDoc(mref(adm5, 'fin-in-4'), annul()));
    await allowed('pero anula un egreso', () => updateDoc(mref(adm5, 'fin-eg-3'), annul()));
    await allowed('y registra pagos', () => setDoc(mref(adm5, 'adm5-in'), mv('adm5-in', { type: 'income' })));
    await allowed('y cambia la cuota', () => patchCfg(adm5, { fee: 320 }));
    await denied('admin sin finanzas.usar: ninguna accion de finanzas', async () => { await createUserAs(admin, mkUser('u-adm6', 'Admin sin finanzas', 'admin', { privilegios: { 'finanzas.usar': false } }), 'PA060'); const a6 = await loginAs('PA060'); return setDoc(mref(a6, 'adm6-in'), mv('adm6-in', { type: 'income' })); });
    await denied('lo mismo con las acciones sueltas aunque se las pongan (sin el paraguas)', async () => { const a6 = await loginAs('PA060'); return updateDoc(xref(a6, 'res-t1'), { waterUnits: 1, updated_at: ts() }); });

    // ───────── Rondas: una llave por operacion ─────────
    console.log('\nPrivilegios por accion: rondas');
    const cp = (id, name) => ({ id, route_id: 'ruta-test', name, latitude: 14.5, longitude: -90.4, radius_meters: 15, checkpoint_order: 2, is_mandatory: 1, status: 'ACTIVE' });
    const cp1 = rutaTest.checkpoints[0];
    const rutero = await opWith('u-rut', 'PRUT1', 'Crea rutas', ['rondas.rutas_crear']);
    await allowed('rutas: crear crea una ruta', () => setDoc(rref(rutero, 'rondas_rutas', 'ruta-op1'), { ...rutaTest, id: 'ruta-op1', route_code: 'R-950', checkpoints: [] }));
    await allowed('rutas: crear edita nombre y color', () => updateDoc(rref(rutero, 'rondas_rutas', 'ruta-op1'), { name: 'Renombrada', color: '#fff', updated_at: sqlTs() }));
    await denied('rutas: crear no desactiva rutas', () => updateDoc(rref(rutero, 'rondas_rutas', 'ruta-op1'), { status: 'INACTIVE', updated_at: sqlTs() }));
    await denied('rutas: crear no agrega puntos', () => updateDoc(rref(rutero, 'rondas_rutas', 'ruta-op1'), { checkpoints: [cp('cpx', 'X')], updated_at: sqlTs() }));
    await denied('rutas: crear no asigna guardias', () => setDoc(rref(rutero, 'rondas_asignaciones', 'asig-rut'), { ...asig, id: 'asig-rut' }));
    const rutaElim = await opWith('u-rel2', 'PRUT2', 'Elimina rutas', ['rondas.rutas_eliminar']);
    await allowed('rutas: eliminar desactiva una ruta', () => updateDoc(rref(rutaElim, 'rondas_rutas', 'ruta-op1'), { status: 'INACTIVE', updated_at: sqlTs() }));
    await denied('rutas: eliminar no crea rutas', () => setDoc(rref(rutaElim, 'rondas_rutas', 'ruta-op2'), { ...rutaTest, id: 'ruta-op2', route_code: 'R-951' }));
    await denied('rutas: eliminar no cambia el nombre', () => updateDoc(rref(rutaElim, 'rondas_rutas', 'ruta-op1'), { name: 'Otra', updated_at: sqlTs() }));
    const ptC = await opWith('u-ptc', 'PPTC1', 'Agrega puntos', ['rondas.puntos_crear']);
    const ptE = await opWith('u-pte', 'PPTE1', 'Renombra puntos', ['rondas.puntos_editar']);
    const ptD = await opWith('u-ptd', 'PPTD1', 'Quita puntos', ['rondas.puntos_eliminar']);
    const withPoints = (list) => ({ checkpoints: list, updated_at: sqlTs() });
    await denied('puntos: renombrar no agrega', () => updateDoc(rref(ptE, 'rondas_rutas', 'ruta-test'), withPoints([cp1, cp('cp2', 'Dos')])));
    await denied('puntos: eliminar no agrega', () => updateDoc(rref(ptD, 'rondas_rutas', 'ruta-test'), withPoints([cp1, cp('cp2', 'Dos')])));
    await allowed('puntos: agregar agrega un punto', () => updateDoc(rref(ptC, 'rondas_rutas', 'ruta-test'), withPoints([cp1, cp('cp2', 'Dos')])));
    await denied('puntos: agregar no renombra', () => updateDoc(rref(ptC, 'rondas_rutas', 'ruta-test'), withPoints([cp1, cp('cp2', 'Dos bis')])));
    await denied('puntos: eliminar no renombra', () => updateDoc(rref(ptD, 'rondas_rutas', 'ruta-test'), withPoints([cp1, cp('cp2', 'Dos bis')])));
    await allowed('puntos: renombrar cambia el nombre', () => updateDoc(rref(ptE, 'rondas_rutas', 'ruta-test'), withPoints([cp1, cp('cp2', 'Dos bis')])));
    await denied('puntos: agregar no quita', () => updateDoc(rref(ptC, 'rondas_rutas', 'ruta-test'), withPoints([cp1])));
    await denied('puntos: renombrar no quita', () => updateDoc(rref(ptE, 'rondas_rutas', 'ruta-test'), withPoints([cp1])));
    await allowed('puntos: eliminar quita un punto', () => updateDoc(rref(ptD, 'rondas_rutas', 'ruta-test'), withPoints([cp1])));

    const asC = await opWith('u-asc', 'PASC1', 'Crea asignaciones', ['rondas.asignaciones_crear']);
    const asE = await opWith('u-ase', 'PASE1', 'Edita asignaciones', ['rondas.asignaciones_editar']);
    const asD = await opWith('u-asd', 'PASD1', 'Quita asignaciones', ['rondas.asignaciones_eliminar']);
    const asigOp = { ...asig, id: 'asig-op' };
    await denied('asignaciones: editar no crea', () => setDoc(rref(asE, 'rondas_asignaciones', 'asig-op'), asigOp));
    await allowed('asignaciones: crear asigna una ruta', () => setDoc(rref(asC, 'rondas_asignaciones', 'asig-op'), asigOp));
    await denied('asignaciones: crear no edita', () => updateDoc(rref(asC, 'rondas_asignaciones', 'asig-op'), { hour_end: '21:00' }));
    await allowed('asignaciones: editar cambia el horario', () => updateDoc(rref(asE, 'rondas_asignaciones', 'asig-op'), { hour_end: '21:00' }));
    await denied('asignaciones: crear no quita', () => deleteDoc(rref(asC, 'rondas_asignaciones', 'asig-op')));
    await allowed('asignaciones: quitar borra la asignacion', () => deleteDoc(rref(asD, 'rondas_asignaciones', 'asig-op')));

    await setDoc(rref(guard, 'rondas_alertas', 'al-op'), { ...alerta, id: 'al-op' });
    const alVer = await opWith('u-alv', 'PALV1', 'Ve alertas', ['rondas.alertas_ver']);
    const alAck = await opWith('u-ala', 'PALA1', 'Atiende alertas', ['rondas.alertas_atender']);
    const alDel = await opWith('u-ald', 'PALD1', 'Borra alertas', ['rondas.alertas_eliminar']);
    const ack = (uid) => ({ acknowledged: 1, acknowledged_by: uid, acknowledged_at: sqlTs() });
    await allowed('alertas: ver lee el panel de alertas', () => getDocs(rcol(alVer, 'rondas_alertas')));
    await denied('alertas: ver no atiende', () => updateDoc(rref(alVer, 'rondas_alertas', 'al-op'), ack('u-alv')));
    await denied('alertas: borrar no atiende', () => updateDoc(rref(alDel, 'rondas_alertas', 'al-op'), ack('u-ald')));
    await allowed('alertas: atender marca la alerta', () => updateDoc(rref(alAck, 'rondas_alertas', 'al-op'), ack('u-ala')));
    await denied('alertas: atender no borra', () => deleteDoc(rref(alAck, 'rondas_alertas', 'al-op')));
    await allowed('alertas: borrar quita la alerta', () => deleteDoc(rref(alDel, 'rondas_alertas', 'al-op')));

    const monitor = await opWith('u-mon', 'PMON1', 'Mapa en vivo', ['rondas.monitoreo_ver']);
    const monHist = await opWith('u-mnh', 'PMNH1', 'Historial de ubicaciones', ['rondas.monitoreo_historial']);
    await allowed('monitoreo: ver lee las posiciones en vivo', () => getDocs(rcol(monitor, 'rondas_en_vivo')));
    await denied('monitoreo: ver no lee el historial de ubicaciones', () => getDocs(rcol(monitor, 'rondas_ubicaciones')));
    await denied('monitoreo: ver no lee las alertas', () => getDocs(rcol(monitor, 'rondas_alertas')));
    await denied('monitoreo: ver no lee los incidentes', () => getDocs(rcol(monitor, 'rondas_incidentes')));
    await denied('monitoreo: ver no lee los drones', () => getDocs(rcol(monitor, 'rondas_drones')));
    await allowed('monitoreo: el historial lee las ubicaciones', () => getDocs(rcol(monHist, 'rondas_ubicaciones')));
    await allowed('monitoreo: el historial tambien trae el mapa en vivo (cuelga de el)', () => getDocs(rcol(monHist, 'rondas_en_vivo')));
    const rutV = await opWith('u-rtv', 'PRTV1', 'Ve rutas', ['rondas.rutas_ver']);
    const asV = await opWith('u-asv', 'PASV1', 'Ve asignaciones', ['rondas.asignaciones_ver']);
    const recV = await opWith('u-rcv', 'PRCV1', 'Ve recorridos', ['rondas.recorridos_ver']);
    await allowed('rutas: ver lee rutas', () => getDocs(rcol(rutV, 'rondas_rutas')));
    await denied('rutas: ver no lee asignaciones', () => getDocs(rcol(rutV, 'rondas_asignaciones')));
    await denied('rutas: ver no lee recorridos', () => getDocs(rcol(rutV, 'rondas_visitas')));
    await allowed('asignaciones: ver lee la programacion', () => getDocs(rcol(asV, 'rondas_asignaciones')));
    await denied('asignaciones: ver no lee rutas', () => getDocs(rcol(asV, 'rondas_rutas')));
    await allowed('recorridos: ver lee las visitas a puntos', () => getDocs(rcol(recV, 'rondas_visitas')));
    await denied('recorridos: ver no lee rutas', () => getDocs(rcol(recV, 'rondas_rutas')));

    await setDoc(rref(guard, 'rondas_incidentes', 'inc-op'), { ...incidente, id: 'inc-op' });
    const incV = await opWith('u-inv', 'PINV1', 'Ve incidentes', ['rondas.incidentes_ver']);
    const incR = await opWith('u-inr', 'PINR1', 'Resuelve incidentes', ['rondas.incidentes_resolver']);
    const incRep = await opWith('u-inp', 'PINP1', 'Reporta incidentes', ['rondas.incidentes_reportar']);
    await allowed('incidentes: ver lee los incidentes', () => getDocs(rcol(incV, 'rondas_incidentes')));
    await denied('incidentes: ver no los resuelve', () => updateDoc(rref(incV, 'rondas_incidentes', 'inc-op'), { status: 'CLOSED' }));
    await allowed('incidentes: resolver cierra el incidente', () => updateDoc(rref(incR, 'rondas_incidentes', 'inc-op'), { status: 'CLOSED', resolved_by: 'u-inr', resolved_at: sqlTs() }));
    await allowed('incidentes: reportar abre uno a su nombre', () => setDoc(rref(incRep, 'rondas_incidentes', 'inc-rep'), { ...incidente, id: 'inc-rep', reported_by: 'u-inp' }));
    await denied('incidentes: reportar no resuelve', () => updateDoc(rref(incRep, 'rondas_incidentes', 'inc-rep'), { status: 'RESOLVED' }));

    const drOp = await opWith('u-dro', 'PDRO1', 'Opera drones', ['rondas.drones_operar']);
    const drReg = await opWith('u-drr', 'PDRR1', 'Registra drones', ['rondas.drones_registrar']);
    await allowed('drones: operar cambia el estado', () => updateDoc(rref(drOp, 'rondas_drones', 'dron-test'), { status: 'ACTIVE' }));
    await denied('drones: operar no registra', () => setDoc(rref(drOp, 'rondas_drones', 'dron-op'), { ...dron, id: 'dron-op' }));
    await allowed('drones: registrar da de alta uno', () => setDoc(rref(drReg, 'rondas_drones', 'dron-op'), { ...dron, id: 'dron-op' }));
    await denied('drones: registrar no los opera', () => updateDoc(rref(drReg, 'rondas_drones', 'dron-op'), { status: 'DISPATCHED' }));

    // Patrulla: iniciar, marcar, terminar y compartir la ubicacion
    const turnoDe = (uid, id, extra = {}) => ({ id, company_id: A, guard_id: uid, route_id: 'ruta-test', scheduled_start: sqlTs(), status: 'SCHEDULED', created_at: sqlTs(), ...extra });
    const p1 = await opWith('u-p1', 'PPA01', 'Patrulla iniciar', ['rondas.patrulla_iniciar']);
    const p2 = await opWith('u-p2', 'PPA02', 'Patrulla marcar', ['rondas.patrulla_marcar']);
    const p3 = await opWith('u-p3', 'PPA03', 'Patrulla terminar', ['rondas.patrulla_terminar']);
    const p4 = await opWith('u-p4', 'PPA04', 'Patrulla rastrear', ['rondas.patrulla_rastrear']);
    await allowed('patrulla: iniciar crea su turno', () => setDoc(rref(p1, 'rondas_turnos', 'turno-p1'), turnoDe('u-p1', 'turno-p1')));
    await allowed('patrulla: iniciar hace el check-in', () => updateDoc(rref(p1, 'rondas_turnos', 'turno-p1'), { status: 'ACTIVE', actual_start: sqlTs() }));
    await allowed('patrulla: iniciar abre una ronda', () => setDoc(rref(p1, 'rondas_rondas', 'ronda-p1'), { ...ronda, id: 'ronda-p1', shift_id: 'turno-p1', guard_id: 'u-p1' }));
    await denied('patrulla: iniciar no marca puntos', () => setDoc(rref(p1, 'rondas_visitas', 'visita-p1'), { ...visita, id: 'visita-p1', guard_id: 'u-p1' }));
    await denied('patrulla: iniciar no termina el turno', () => updateDoc(rref(p1, 'rondas_turnos', 'turno-p1'), { status: 'COMPLETED', actual_end: sqlTs() }));
    await denied('patrulla: iniciar no comparte la ubicacion', () => setDoc(rref(p1, 'rondas_en_vivo', 'u-p1'), { ...posicion, user_id: 'u-p1' }));
    await allowed('patrulla: marcar registra la visita a un punto', () => setDoc(rref(p2, 'rondas_visitas', 'visita-p2'), { ...visita, id: 'visita-p2', guard_id: 'u-p2' }));
    await denied('patrulla: marcar no abre rondas', () => setDoc(rref(p2, 'rondas_rondas', 'ronda-p2'), { ...ronda, id: 'ronda-p2', guard_id: 'u-p2' }));
    await denied('patrulla: marcar no crea turnos', () => setDoc(rref(p2, 'rondas_turnos', 'turno-p2'), turnoDe('u-p2', 'turno-p2')));
    await setDoc(rref(admin, 'rondas_turnos', 'turno-p3'), turnoDe('u-p3', 'turno-p3', { status: 'ACTIVE' }));
    await denied('patrulla: terminar no inicia el turno', () => updateDoc(rref(p3, 'rondas_turnos', 'turno-p3'), { status: 'ACTIVE', actual_start: sqlTs() }));
    await allowed('patrulla: terminar cierra su turno', () => updateDoc(rref(p3, 'rondas_turnos', 'turno-p3'), { status: 'COMPLETED', actual_end: sqlTs() }));
    await allowed('patrulla: rastrear comparte la ubicacion en vivo', () => setDoc(rref(p4, 'rondas_en_vivo', 'u-p4'), { ...posicion, user_id: 'u-p4' }));
    await allowed('patrulla: rastrear guarda el historial', () => setDoc(rref(p4, 'rondas_ubicaciones', 'ubi-p4'), { ...posicion, user_id: 'u-p4' }));
    await denied('patrulla: rastrear no inicia turnos', () => setDoc(rref(p4, 'rondas_turnos', 'turno-p4'), turnoDe('u-p4', 'turno-p4')));
    await allowed('patrulla: quien patrulla borra su posicion al terminar', () => deleteDoc(rref(p4, 'rondas_en_vivo', 'u-p4')));

    // Personal y configuracion
    const supAs = await opWith('u-sas', 'PSAS1', 'Asigna supervisores', ['rondas.supervisores_asignar']);
    await allowed('supervisores: asignar pone al guardia a cargo de un supervisor', () => setDoc(rref(supAs, 'rondas_personal', 'u-pedro'), { id: 'u-pedro', company_id: A, supervisor_id: 'u-samuel', updated_at: sqlTs() }, { merge: true }));
    await denied('supervisores: asignar no edita el expediente', () => setDoc(rref(supAs, 'rondas_personal', 'u-pedro'), { id: 'u-pedro', company_id: A, document_id: '123', updated_at: sqlTs() }, { merge: true }));
    const cfgRondas = await opWith('u-crn', 'PCRN1', 'Config de rondas', ['rondas.ajustes_panicovecinos']);
    await allowed('rondas: guardar la configuracion', () => setDoc(rref(cfgRondas, 'rondas_config', 'general'), { company_id: A, neighbor_panic_enabled: 1, updated_at: sqlTs() }, { merge: true }));
    await denied('rondas: quien solo ve alertas no guarda la configuracion', () => setDoc(rref(alVer, 'rondas_config', 'general'), { company_id: A, neighbor_panic_enabled: 0 }, { merge: true }));
    await allowed('rondas: el administrador de siempre conserva todo (rutas, puntos, asignaciones, alertas, drones, configuracion)', async () => {
        await updateDoc(rref(admin, 'rondas_rutas', 'ruta-test'), withPoints([cp1, cp('cp9', 'Nueve')]));
        await updateDoc(rref(admin, 'rondas_rutas', 'ruta-test'), withPoints([cp1]));
        await setDoc(rref(admin, 'rondas_asignaciones', 'asig-adm'), { ...asig, id: 'asig-adm' });
        await deleteDoc(rref(admin, 'rondas_asignaciones', 'asig-adm'));
        await setDoc(rref(admin, 'rondas_config', 'general'), { company_id: A, neighbor_panic_enabled: 1, updated_at: sqlTs() }, { merge: true });
        await updateDoc(rref(admin, 'rondas_drones', 'dron-test'), { status: 'ACTIVE' });
    });
    await allowed('rondas: el supervisor de siempre sigue patrullando y administrando', async () => {
        await setDoc(rref(sup, 'rondas_turnos', 'turno-sup'), turnoDe('u-samuel', 'turno-sup'));
        await setDoc(rref(sup, 'rondas_visitas', 'visita-sup'), { ...visita, id: 'visita-sup', guard_id: 'u-samuel' });
        await setDoc(rref(sup, 'rondas_en_vivo', 'u-samuel'), { ...posicion, user_id: 'u-samuel' });
        await setDoc(rref(sup, 'rondas_rutas', 'ruta-sup'), { ...rutaTest, id: 'ruta-sup', route_code: 'R-960' });
    });
    await denied('rondas: un supervisor al que se le quita "marcar puntos" ya no marca', async () => {
        await createUserAs(admin, mkUser('u-sup2', 'Supervisor sin marcar', 'supervisor', { privilegios: { 'rondas.patrulla_marcar': false } }), 'PSU20');
        const s2 = await loginAs('PSU20');
        return setDoc(rref(s2, 'rondas_visitas', 'visita-s2'), { ...visita, id: 'visita-s2', guard_id: 'u-sup2' });
    });
    await allowed('rondas: ese mismo supervisor sigue iniciando turnos', async () => {
        const s2 = await loginAs('PSU20');
        return setDoc(rref(s2, 'rondas_turnos', 'turno-s2'), turnoDe('u-sup2', 'turno-s2'));
    });

    // ───────── SISDEL: llaves nuevas ─────────
    console.log('\nPrivilegios por accion: SISDEL');
    await createUserAs(admin, mkUser('u-v30', 'Vecino Treinta', 'vecino', { casa: 'Casa 30' }), 'PV030');
    const sinEstado = await opWith('u-ses', 'PSES1', 'Edita sin estado', ['usuarios.editar']);
    const conEstado = await opWith('u-ces', 'PCES1', 'Edita con estado', ['usuarios.estado']);
    await allowed('usuarios: editar cambia el telefono', () => updateDoc(uref(sinEstado, 'u-v30'), { phone: '5555-3030' }));
    await denied('usuarios: editar sin "estado" no desactiva', () => updateDoc(uref(sinEstado, 'u-v30'), { active: false }));
    await allowed('usuarios: "estado" desactiva a un usuario', () => updateDoc(uref(conEstado, 'u-v30'), { active: false }));
    await allowed('usuarios: "estado" lo reactiva', () => updateDoc(uref(conEstado, 'u-v30'), { active: true }));
    await denied('usuarios: sin "pago" nadie cambia el estado de pago a mano', () => updateDoc(uref(sinEstado, 'u-v30'), { paymentStatus: 'moroso' }));

    const vehNuevo = (id, owner = 'u-ana') => ({ id, condominioId: A, userId: owner, plate: `P-${id}`, plateNorm: `P${id}`.replace(/-/g, ''), brand: '', model: '', color: '', marbeteCode: `M${id}`.slice(0, 8), createdAt: ts() });
    const vehC = await opWith('u-vc', 'PVEC1', 'Crea vehiculos', ['vehiculos.crear']);
    const vehE = await opWith('u-ve', 'PVEE1', 'Edita vehiculos', ['vehiculos.editar']);
    const vehD = await opWith('u-vd', 'PVED1', 'Elimina vehiculos', ['vehiculos.eliminar']);
    await allowed('vehiculos: crear registra un vehiculo', () => setDoc(rref(vehC, 'vehiculos', 'veh-op'), vehNuevo('veh-op')));
    await denied('vehiculos: crear no edita', () => updateDoc(rref(vehC, 'vehiculos', 'veh-op'), { color: 'rojo' }));
    await denied('vehiculos: crear no elimina', () => deleteDoc(rref(vehC, 'vehiculos', 'veh-op')));
    await allowed('vehiculos: editar cambia el color', () => updateDoc(rref(vehE, 'vehiculos', 'veh-op'), { color: 'azul' }));
    await denied('vehiculos: editar no crea', () => setDoc(rref(vehE, 'vehiculos', 'veh-op2'), vehNuevo('veh-op2')));
    await denied('vehiculos: eliminar no edita', () => updateDoc(rref(vehD, 'vehiculos', 'veh-op'), { color: 'verde' }));
    await allowed('vehiculos: eliminar quita el vehiculo', () => deleteDoc(rref(vehD, 'vehiculos', 'veh-op')));
    await denied('vehiculos: quien gestiona visitas no crea visitas sin "crear visitas"', () => setDoc(rref(vehC, 'visitas', 'vis-veh'), { id: 'vis-veh', condominioId: A, userId: 'u-ana', visitorName: 'x', visitDate: localDate(0), status: 'pending', createdAt: ts() }));

    const msgEnv = await opWith('u-men', 'PMEN1', 'Envia mensajes', ['mensajes.enviar']);
    const msgDel = await opWith('u-mel', 'PMEL1', 'Elimina mensajes', ['mensajes.eliminar']);
    const msgOne = (id) => ({ id, condominioId: A, fromName: 'Prueba', toRole: 'all', subject: 'Aviso', body: 'x', read: false, createdAt: ts() });
    await allowed('mensajes: enviar publica un mensaje', () => setDoc(rref(msgEnv, 'mensajes', 'msg-op'), msgOne('msg-op')));
    await denied('mensajes: enviar no elimina', () => deleteDoc(rref(msgEnv, 'mensajes', 'msg-op')));
    await allowed('mensajes: eliminar borra un mensaje', () => deleteDoc(rref(msgDel, 'mensajes', 'msg-op')));
    await denied('mensajes: quien no recibe mensajes no los lee', async () => { const sinMsg = await (async () => { await createUserAs(admin, mkUser('u-nom', 'No recibe', 'operador', { privilegios: { 'mensajes.recibir': false, 'usuarios.panel': true, 'usuarios.ver': true } }), 'PNOM1'); return loginAs('PNOM1'); })(); return getDocs(query(rcol(sinMsg, 'mensajes'), where('toRole', 'in', ['all', 'operador']))); });

    // Panico: atender, resolver, cancelar, contactos
    await setDoc(rref(ana, 'alertas_panico', 'pan-x1'), panico('pan-x1'));
    await setDoc(rref(ana, 'alertas_panico', 'pan-x2'), panico('pan-x2'));
    const pAt = await opWith('u-pat', 'PPAT1', 'Atiende panico', ['panico.atender']);
    const pRes = await opWith('u-pre', 'PPRE1', 'Resuelve panico', ['panico.resolver']);
    await allowed('panico: atender marca la alerta como atendida', () => updateDoc(rref(pAt, 'alertas_panico', 'pan-x1'), { status: 'ATTENDED', attendedBy: 'u-pat', attendedByName: 'Atiende', attendedAt: ts() }));
    await denied('panico: atender no la resuelve', () => updateDoc(rref(pAt, 'alertas_panico', 'pan-x2'), { status: 'RESOLVED', resolvedBy: 'u-pat', resolvedByName: 'Atiende', resolvedAt: ts() }));
    await allowed('panico: resolver la cierra', () => updateDoc(rref(pRes, 'alertas_panico', 'pan-x2'), { status: 'RESOLVED', resolvedBy: 'u-pre', resolvedByName: 'Resuelve', resolvedAt: ts() }));
    await createUserAs(admin, mkUser('u-v31', 'Vecino sin cancelar', 'vecino', { casa: 'Casa 31', privilegios: { 'panico.cancelar': false } }), 'PV031');
    await createUserAs(admin, mkUser('u-v32', 'Vecino que cancela', 'vecino', { casa: 'Casa 32' }), 'PV032');
    const v31 = await loginAs('PV031');
    const v32 = await loginAs('PV032');
    await setDoc(rref(v31, 'alertas_panico', 'pan-x3'), panico('pan-x3', { userId: 'u-v31', userName: 'Vecino sin cancelar' }));
    await setDoc(rref(v32, 'alertas_panico', 'pan-x4'), panico('pan-x4', { userId: 'u-v32', userName: 'Vecino que cancela' }));
    await denied('panico: un vecino sin "cancelar" no cancela su alerta', () => updateDoc(rref(v31, 'alertas_panico', 'pan-x3'), { status: 'CANCELLED', cancelledAt: ts() }));
    await allowed('panico: el vecino de siempre si la cancela', () => updateDoc(rref(v32, 'alertas_panico', 'pan-x4'), { status: 'CANCELLED', cancelledAt: ts() }));
    const pVer = await opWith('u-pvr', 'PPVR1', 'Ve panico', ['panico.ver']);
    const pCon = await opWith('u-pcn', 'PPCN1', 'Ve contactos', ['panico.contactos']);
    await allowed('panico: ver lee las alertas', () => getDocs(query(rcol(pVer, 'alertas_panico'), where('status', 'in', ['ACTIVE', 'ATTENDED']))));
    await denied('panico: ver sin "contactos" no lee los familiares', () => getDocs(rcol(pVer, 'emergencia')));
    await allowed('panico: contactos lee los familiares de emergencia', () => getDocs(rcol(pCon, 'emergencia')));

    // Garita: verificar codigos e ingresos
    const gVer = await opWith('u-gve', 'PGVE1', 'Verifica codigos', ['garita.verificar']);
    const gIng = await opWith('u-gin', 'PGIN1', 'Registra ingresos', ['garita.ingreso']);
    equal('garita: verificar valida un codigo de vecino', (await httpsCallable(gVer.functions, 'verifyAccessCode')({ code: 'VA101' })).data.user?.name, 'Ana García');
    await denied('garita: registrar ingresos no valida codigos', () => httpsCallable(gIng.functions, 'verifyAccessCode')({ code: 'VA101' }));
    await allowed('garita: ingreso marca la entrada de una visita', () => updateDoc(rref(gIng, 'visitas', 'vis-sec'), { status: 'entered', enteredAt: ts() }));
    await denied('garita: verificar no marca entradas', () => updateDoc(rref(gVer, 'visitas', 'vis-sec'), { status: 'entered', enteredAt: ts() }));
    await denied('garita: verificar no escribe el historial', () => setDoc(rref(gVer, 'camera_logs', 'log-ver'), { id: 'log-ver', condominioId: A, plate: 'X', status: 'Authorized', reason: '', createdAt: ts() }));
    await allowed('garita: ingreso escribe el historial', () => setDoc(rref(gIng, 'camera_logs', 'log-ing'), { id: 'log-ing', condominioId: A, plate: 'X', status: 'Authorized', reason: '', createdAt: ts() }));

    // Garita: salidas (la hora de salida de una visita y las salidas de vecinos en `salidas`)
    const gSal = await opWith('u-gsa', 'PGSA1', 'Registra salidas', ['garita.salida']);
    const exitDoc = (id, kind, extra = {}) => ({ id, condominioId: A, kind, plate: 'P123ABC', name: 'Ana García', casa: 'Casa 12', userId: 'u-ana', reason: 'Marbete QR', createdAt: ts(), ...extra });
    await setDoc(rref(admin, 'visitas', 'vis-sal2'), { id: 'vis-sal2', condominioId: A, userId: 'u-ana', visitorName: 'Aun no llega', visitorInfo: '', vehiclePlate: '', plateNorm: '', visitDate: localDate(0), visitTime: null, casa: 'Casa 12', qrCode: 'VISSAL2', status: 'pending', visitType: null, endDate: null, enteredAt: null, createdAt: ts() });
    await allowed('garita: salida marca la hora de salida de una visita que ya ingreso', () => updateDoc(rref(gSal, 'visitas', 'vis-sec'), { exitedAt: ts() }));
    await denied('garita: salida no cambia el estado de la visita a la vez', () => updateDoc(rref(gSal, 'visitas', 'vis-sec'), { exitedAt: ts(), status: 'pending' }));
    await denied('garita: salida no cambia otros datos de la visita', () => updateDoc(rref(gSal, 'visitas', 'vis-sec'), { exitedAt: ts(), visitorName: 'Otro' }));
    await denied('garita: la hora de salida es un texto', () => updateDoc(rref(gSal, 'visitas', 'vis-sec'), { exitedAt: 12345 }));
    await denied('garita: no hay salida de una visita que no ha ingresado', () => updateDoc(rref(gSal, 'visitas', 'vis-sal2'), { exitedAt: ts() }));
    await denied('garita: registrar ingresos no marca salidas', () => updateDoc(rref(gIng, 'visitas', 'vis-sec'), { exitedAt: ts() }));
    await allowed('garita: salida registra la salida de un vehiculo', () => setDoc(rref(gSal, 'salidas', 'sal-1'), exitDoc('sal-1', 'vehiculo')));
    await allowed('garita: salida registra la salida de un residente', () => setDoc(rref(gSal, 'salidas', 'sal-2'), exitDoc('sal-2', 'residente', { plate: '' })));
    await denied('garita: una salida de vecino es de vehiculo o de residente', () => setDoc(rref(gSal, 'salidas', 'sal-3'), exitDoc('sal-3', 'visita')));
    await denied('garita: no escribe salidas de otro condominio', () => setDoc(rref(gSal, 'salidas', 'sal-4'), exitDoc('sal-4', 'vehiculo', { condominioId: B })));
    await denied('garita: registrar ingresos no registra salidas de vecinos', () => setDoc(rref(gIng, 'salidas', 'sal-5'), exitDoc('sal-5', 'vehiculo')));
    await denied('garita: salida sola no escribe el historial de ingresos', () => setDoc(rref(gSal, 'camera_logs', 'log-sal'), { id: 'log-sal', condominioId: A, plate: 'X', status: 'Authorized', reason: '', createdAt: ts() }));
    await denied('garita: salida sin ver el historial no lee las salidas', () => getDocs(rcol(gSal, 'salidas')));
    await denied('garita: una salida registrada no se edita', () => updateDoc(rref(gSal, 'salidas', 'sal-1'), { name: 'Otro' }));

    // Registro de ingresos y salidas (accesos.js): un registro por cada movimiento; solo se agrega, con el usuario de quien lo registra
    const accDoc = (id, who, extra = {}) => ({ id, condominioId: A, at: ts(), day: localDate(0), direction: 'entrada', kind: 'residente', via: 'qr', outcome: 'autorizado', moroso: false, source: 'garita',
        guardId: who, guardName: 'Guardia', userId: 'u-ana', name: 'Ana García', casa: 'Casa 12', reason: 'Acceso QR', ...extra });
    await allowed('accesos: registrar ingresos anota un ingreso con sus campos', () => setDoc(rref(gIng, 'accesos', 'acc-1'), accDoc('acc-1', 'u-gin')));
    await allowed('accesos: un ingreso de visita lleva la visita, su vecino y su placa', () => setDoc(rref(gIng, 'accesos', 'acc-v'), accDoc('acc-v', 'u-gin', { kind: 'visita', visitId: 'vis-hoy', visitorName: 'Roberto Herrera', visitType: 'temporal', plate: 'P-123ABC', via: 'lista' })));
    await allowed('accesos: un ingreso con aviso de mora', () => setDoc(rref(gIng, 'accesos', 'acc-m'), accDoc('acc-m', 'u-gin', { outcome: 'aviso_mora', moroso: true, kind: 'vehiculo', vehicleId: 'veh-maria-1', plate: 'P-111MOR' })));
    await allowed('accesos: un ingreso leido con el lector USB de pistola (medio lector)', () => setDoc(rref(gIng, 'accesos', 'acc-l'), accDoc('acc-l', 'u-gin', { via: 'lector', kind: 'vehiculo', vehicleId: 'veh-ana-1', plate: 'P-987XYZ' })));
    await allowed('accesos: registrar salidas anota una salida', () => setDoc(rref(gSal, 'accesos', 'acc-2'), accDoc('acc-2', 'u-gsa', { direction: 'salida' })));
    await denied('accesos: registrar ingresos no anota salidas', () => setDoc(rref(gIng, 'accesos', 'acc-3'), accDoc('acc-3', 'u-gin', { direction: 'salida' })));
    await denied('accesos: registrar salidas no anota ingresos', () => setDoc(rref(gSal, 'accesos', 'acc-4'), accDoc('acc-4', 'u-gsa')));
    await denied('accesos: verificar codigos solo no anota nada', () => setDoc(rref(gVer, 'accesos', 'acc-5'), accDoc('acc-5', 'u-gve')));
    await denied('accesos: nadie anota a nombre de otro guardia', () => setDoc(rref(gIng, 'accesos', 'acc-6'), accDoc('acc-6', 'u-fernando')));
    await denied('accesos: el registro dice que lo hizo la garita (la camara escribe desde el servidor)', () => setDoc(rref(gIng, 'accesos', 'acc-7'), accDoc('acc-7', 'u-gin', { source: 'camara' })));
    await denied('accesos: no se anota un campo de mas', () => setDoc(rref(gIng, 'accesos', 'acc-8'), accDoc('acc-8', 'u-gin', { secreto: 'x' })));
    await denied('accesos: no se anota sin alguno de los campos fijos', async () => { const d = accDoc('acc-9', 'u-gin'); delete d.day; return setDoc(rref(gIng, 'accesos', 'acc-9'), d); });
    await denied('accesos: el id es el del documento', () => setDoc(rref(gIng, 'accesos', 'acc-10'), accDoc('otro-id', 'u-gin')));
    await denied('accesos: no se anota en otro condominio', () => setDoc(rref(gIng, 'accesos', 'acc-11'), accDoc('acc-11', 'u-gin', { condominioId: B })));
    await denied('accesos: el movimiento, el medio y el resultado son de la lista', async () => {
        await setDoc(rref(gIng, 'accesos', 'acc-12'), accDoc('acc-12', 'u-gin', { via: 'telepatia' }));
    });
    await denied('accesos: el tipo es de la lista', () => setDoc(rref(gIng, 'accesos', 'acc-13'), accDoc('acc-13', 'u-gin', { kind: 'mascota' })));
    await denied('accesos: el resultado es de la lista', () => setDoc(rref(gIng, 'accesos', 'acc-14'), accDoc('acc-14', 'u-gin', { outcome: 'quien sabe' })));
    await denied('accesos: un texto no pasa de 300 letras', () => setDoc(rref(gIng, 'accesos', 'acc-15'), accDoc('acc-15', 'u-gin', { reason: 'x'.repeat(301) })));
    await denied('accesos: la fecha es un texto de 24 letras', () => setDoc(rref(gIng, 'accesos', 'acc-16'), accDoc('acc-16', 'u-gin', { at: 12345 })));
    await denied('accesos: moroso es verdadero o falso', () => setDoc(rref(gIng, 'accesos', 'acc-17'), accDoc('acc-17', 'u-gin', { moroso: 'si' })));
    await denied('accesos: un registro no se cambia', () => updateDoc(rref(gIng, 'accesos', 'acc-1'), { outcome: 'denegado' }));
    await denied('accesos: un registro no se borra (ni el administrador)', () => deleteDoc(rref(admin, 'accesos', 'acc-1')));
    await denied('accesos: el administrador tampoco cambia uno', () => updateDoc(rref(admin, 'accesos', 'acc-1'), { name: 'Otro' }));
    await denied('accesos: el master tampoco borra uno desde una pantalla', () => deleteDoc(doc(master.db, `condominios/${A}/accesos/acc-1`)));
    await denied('accesos: un vecino no anota', () => setDoc(rref(ana, 'accesos', 'acc-18'), accDoc('acc-18', 'u-ana')));
    await denied('accesos: un vecino no los lee', () => getDocs(rcol(ana, 'accesos')));
    await allowed('accesos: el administrador los lee', async () => { const snap = await getDocs(rcol(admin, 'accesos')); if (snap.size < 3) throw new Error(`esperaba 3 o mas, hay ${snap.size}`); });
    await allowed('accesos: el guardia que ve el historial los lee por fecha', () => getDocs(query(rcol(guard, 'accesos'), where('at', '>=', '2000-01-01T00:00:00.000Z'), orderBy('at', 'desc'))));
    await allowed('accesos: el auditor los lee', () => getDocs(rcol(auditor, 'accesos')));
    await denied('accesos: el auditor no anota', () => setDoc(rref(auditor, 'accesos', 'acc-19'), accDoc('acc-19', 'u-sofia')));
    await denied('accesos: quien registra salidas sin ver el historial no los lee', () => getDocs(rcol(gSal, 'accesos')));
    await denied('accesos: no se leen los de otro condominio', () => getDocs(collection(guard.db, `condominios/${B}/accesos`)));
    await createUserAs(admin, mkUser('u-gar2', 'Garitero de plantilla', 'operador', { privilegios: overridesOf('sys-garitero') }), 'PGAR2');
    const gar2 = await loginAs('PGAR2');
    await allowed('el garitero de la plantilla registra salidas', () => setDoc(rref(gar2, 'salidas', 'sal-6'), exitDoc('sal-6', 'vehiculo')));
    await allowed('el garitero de la plantilla lee las salidas del dia', () => getDocs(rcol(gar2, 'salidas')));
    await allowed('el administrador lee las salidas (reportes)', () => getDocs(rcol(admin, 'salidas')));
    await allowed('el auditor lee las salidas', () => getDocs(rcol(auditor, 'salidas')));
    await denied('el auditor no registra salidas', () => setDoc(rref(auditor, 'salidas', 'sal-7'), exitDoc('sal-7', 'vehiculo')));
    await denied('un vecino no lee las salidas', () => getDocs(rcol(ana, 'salidas')));
    await denied('un vecino no registra salidas', () => setDoc(rref(ana, 'salidas', 'sal-8'), exitDoc('sal-8', 'vehiculo')));
    await denied('ni el administrador edita una salida registrada', () => updateDoc(rref(admin, 'salidas', 'sal-1'), { name: 'Otro' }));
    await allowed('el administrador borra una salida (historial)', () => deleteDoc(rref(admin, 'salidas', 'sal-6')));

    // Vecino: historial, visitas temporales, contactos y quitar vehiculos
    await createUserAs(admin, mkUser('u-v33', 'Vecino sin historial', 'vecino', { casa: 'Casa 33', privilegios: { 'vecino.historial': false } }), 'PV033');
    await createUserAs(admin, mkUser('u-v34', 'Vecino sin temporales', 'vecino', { casa: 'Casa 34', privilegios: { 'vecino.temporal': false } }), 'PV034');
    await createUserAs(admin, mkUser('u-v35', 'Vecino sin contactos', 'vecino', { casa: 'Casa 35', privilegios: { 'vecino.contactos': false } }), 'PV035');
    await createUserAs(admin, mkUser('u-v36', 'Vecino sin quitar vehiculos', 'vecino', { casa: 'Casa 36', privilegios: { 'vecino.vehiculos_quitar': false } }), 'PV036');
    const v33 = await loginAs('PV033');
    const v34 = await loginAs('PV034');
    const v35 = await loginAs('PV035');
    const v36 = await loginAs('PV036');
    await allowed('vecino: ver su historial de visitas', () => getDocs(query(rcol(ana, 'visitas'), where('userId', '==', 'u-ana'))));
    await denied('vecino: sin "historial" no lee sus visitas', () => getDocs(query(rcol(v33, 'visitas'), where('userId', '==', 'u-v33'))));
    const visitaVecino = (uid, id, extra = {}) => ({ id, condominioId: A, userId: uid, visitorName: 'Visita', visitorInfo: '', vehiclePlate: '', plateNorm: '', visitDate: localDate(0), visitTime: null, casa: '', qrCode: id.toUpperCase(), status: 'pending', visitType: null, endDate: null, enteredAt: null, createdAt: ts(), ...extra });
    await allowed('vecino: sin "temporales" si registra una visita de un dia', () => setDoc(rref(v34, 'visitas', 'vis-v34'), visitaVecino('u-v34', 'vis-v34')));
    await denied('vecino: sin "temporales" no registra un acceso temporal', () => setDoc(rref(v34, 'visitas', 'vis-v34b'), visitaVecino('u-v34', 'vis-v34b', { visitType: 'temporal', endDate: localDate(5) })));
    await allowed('vecino: de siempre registra un acceso temporal', () => setDoc(rref(ana, 'visitas', 'vis-ana-temp'), visitaVecino('u-ana', 'vis-ana-temp', { visitType: 'temporal', endDate: localDate(5) })));

    // Panel del vecino (Configuracion > Panel del vecino, 2026-11-24): el condominio enciende o apaga para TODOS los vecinos el
    // marbete y los pases de visita. Los pases los hacen cumplir las reglas (vecinoOpcion); el marbete es de pantalla
    console.log('\nPanel del vecino: marbete y pases para todos');
    {
        const pcRef = (c, id = 'general') => rref(c, 'vecino_config', id);
        const pc = (c, extra = {}) => ({ marbete: true, visitas: true, temporal: true, marbeteNote: '', visitasNote: '', updatedAt: new Date().toISOString(), updatedBy: { id: c.auth.currentUser.uid, name: 'Prueba' }, ...extra });
        await allowed('panel del vecino: el vecino lee la configuracion (su portal la necesita), aunque todavia no exista', () => getDoc(pcRef(ana)));
        await denied('panel del vecino: el vecino no la cambia', () => setDoc(pcRef(ana), pc(ana, { visitas: true })));
        await denied('panel del vecino: el supervisor no la cambia', () => setDoc(pcRef(sup), pc(sup)));
        await denied('panel del vecino: el auditor no la cambia', () => setDoc(pcRef(auditor), pc(auditor)));
        await denied('panel del vecino: no se guarda a nombre de otro', () => setDoc(pcRef(admin), pc(admin, { updatedBy: { id: 'u-otro', name: 'Otro' } })));
        await denied('panel del vecino: no admite campos de mas', () => setDoc(pcRef(admin), pc(admin, { garita: false })));
        await denied('panel del vecino: los interruptores son si o no', () => setDoc(pcRef(admin), pc(admin, { visitas: 'no' })));
        await denied('panel del vecino: el mensaje tiene su largo', () => setDoc(pcRef(admin), pc(admin, { visitasNote: 'x'.repeat(201) })));
        await denied('panel del vecino: un solo documento (general)', () => setDoc(pcRef(admin, 'otro'), pc(admin)));
        await allowed('panel del vecino: un pase de antes de apagar', () => setDoc(rref(ana, 'visitas', 'vis-ana-off'), visitaVecino('u-ana', 'vis-ana-off')));
        await allowed('panel del vecino: el administrador apaga los pases de visita', () => setDoc(pcRef(admin), pc(admin, { visitas: false, visitasNote: 'Llame a la oficina' })));
        await denied('panel del vecino: con los pases apagados el vecino no genera un pase', () => setDoc(rref(ana, 'visitas', 'vis-ana-off2'), visitaVecino('u-ana', 'vis-ana-off2')));
        await denied('panel del vecino: ni cambia uno que ya tenia', () => updateDoc(rref(ana, 'visitas', 'vis-ana-off'), { visitorName: 'Otra visita' }));
        await allowed('panel del vecino: la oficina si genera el pase de un vecino', () => setDoc(rref(admin, 'visitas', 'vis-ofi-off'), visitaVecino('u-ana', 'vis-ofi-off')));
        await allowed('panel del vecino: el vecino si cancela su pase', () => deleteDoc(rref(ana, 'visitas', 'vis-ana-off')));
        await allowed('panel del vecino: el administrador enciende los pases y apaga los accesos temporales', () => setDoc(pcRef(admin), pc(admin, { temporal: false })));
        await allowed('panel del vecino: el vecino vuelve a generar pases de un dia', () => setDoc(rref(ana, 'visitas', 'vis-ana-on'), visitaVecino('u-ana', 'vis-ana-on')));
        await denied('panel del vecino: con los temporales apagados no genera un acceso temporal', () => setDoc(rref(ana, 'visitas', 'vis-ana-t2'), visitaVecino('u-ana', 'vis-ana-t2', { visitType: 'temporal', endDate: localDate(5) })));
        await denied('panel del vecino: ni convierte un pase en temporal', () => updateDoc(rref(ana, 'visitas', 'vis-ana-on'), { visitType: 'temporal', endDate: localDate(5) }));
        await allowed('panel del vecino: el administrador apaga el marbete (solo se guarda: lo aplica el portal)', () => setDoc(pcRef(admin), pc(admin, { marbete: false })));
        equal('panel del vecino: el vecino lee lo que apago la administracion', ((await getDoc(pcRef(ana))).data() || {}).marbete, false);
        await denied('panel del vecino: no se borra', () => deleteDoc(pcRef(admin)));
        await allowed('panel del vecino: queda todo encendido otra vez', () => setDoc(pcRef(admin), pc(admin)));
        await allowed('panel del vecino: encendido, el vecino genera accesos temporales como siempre', () => setDoc(rref(ana, 'visitas', 'vis-ana-t3'), visitaVecino('u-ana', 'vis-ana-t3', { visitType: 'temporal', endDate: localDate(5) })));
        // Limites de los pases de los vecinos (2026-12-02, OIKOS > Configuracion): acompanantes por pase y pases por dia; la oficina no
        // tiene limite. Con pases por dia, el pase y su contador (visitas_cupo/{vecino}_{dia}) se escriben juntos
        {
            const cupoRef = (c, uid, day) => rref(c, 'visitas_cupo', `${uid}_${day}`);
            const dia = localDate(3), otroDia = localDate(4);
            const cupoDoc = (uid, day, n) => ({ userId: uid, day, n, updatedAt: new Date().toISOString() });
            const conCupo = async (c, uid, id, n, extra = {}, day = dia) => { const b = writeBatch(c.db); b.set(rref(c, 'visitas', id), visitaVecino(uid, id, { visitDate: day, ...extra })); b.set(cupoRef(c, uid, day), cupoDoc(uid, day, n)); await b.commit(); };
            await denied('limites de los pases: no mas de 30 acompanantes', () => setDoc(pcRef(admin), pc(admin, { maxAcompanantes: 31 })));
            await denied('limites de los pases: al menos un pase por dia (para no dar pases se apagan)', () => setDoc(pcRef(admin), pc(admin, { maxPasesDia: 0 })));
            await denied('limites de los pases: son numeros enteros', () => setDoc(pcRef(admin), pc(admin, { maxPasesDia: '2' })));
            await denied('limites de los pases: el vecino no los cambia', () => setDoc(pcRef(ana), pc(ana, { maxPasesDia: 50 })));
            await allowed('limites de los pases: el administrador fija 2 acompanantes y 2 pases por dia', () => setDoc(pcRef(admin), pc(admin, { maxAcompanantes: 2, maxPasesDia: 2 })));
            await denied('limites de los pases: un pase con 3 acompanantes no', () => conCupo(ana, 'u-ana', 'vis-lim-3', 1, { acompanantes: 3 }));
            await denied('limites de los pases: un pase sin su contador no', () => setDoc(rref(ana, 'visitas', 'vis-lim-sin'), visitaVecino('u-ana', 'vis-lim-sin', { visitDate: dia, acompanantes: 1 })));
            await denied('limites de los pases: un contador sin su pase tampoco cuenta como pase (y un contador que no empieza en 1 no)', () => setDoc(cupoRef(ana, 'u-ana', dia), cupoDoc('u-ana', dia, 0)));
            await allowed('limites de los pases: el primer pase del dia, con 2 acompanantes y el contador en 1', () => conCupo(ana, 'u-ana', 'vis-lim-1', 1, { acompanantes: 2 }));
            await denied('limites de los pases: el contador no se queda igual (otro pase con el contador en 1)', () => conCupo(ana, 'u-ana', 'vis-lim-x', 1, { acompanantes: 0 }));
            await allowed('limites de los pases: el segundo pase del dia (contador en 2)', () => conCupo(ana, 'u-ana', 'vis-lim-2', 2, { acompanantes: 0 }));
            await denied('limites de los pases: el tercer pase del dia no (pasa de 2)', () => conCupo(ana, 'u-ana', 'vis-lim-4', 3, { acompanantes: 0 }));
            await denied('limites de los pases: el vecino no baja su contador', () => setDoc(cupoRef(ana, 'u-ana', dia), cupoDoc('u-ana', dia, 1)));
            await denied('limites de los pases: ni lo borra', () => deleteDoc(cupoRef(ana, 'u-ana', dia)));
            await denied('limites de los pases: no escribe el contador de otro vecino', () => setDoc(cupoRef(ana, 'u-v34', dia), cupoDoc('u-v34', dia, 1)));
            await allowed('limites de los pases: el vecino lee su contador, aunque todavia no exista', () => getDoc(cupoRef(ana, 'u-ana', localDate(9))));
            await denied('limites de los pases: el vecino no lee el contador de otro', () => getDoc(cupoRef(ana, 'u-v34', dia)));
            equal('limites de los pases: el contador dice cuantos pases genero ese dia', ((await getDoc(cupoRef(admin, 'u-ana', dia))).data() || {}).n, 2);
            await denied('limites de los pases: no cambia el dia de un pase ya generado (asi no se salta el limite)', () => updateDoc(rref(ana, 'visitas', 'vis-lim-1'), { visitDate: otroDia }));
            await denied('limites de los pases: ni sus acompanantes', () => updateDoc(rref(ana, 'visitas', 'vis-lim-1'), { acompanantes: 9 }));
            await allowed('limites de los pases: la oficina si genera mas pases para ese dia, sin limite de acompanantes', () => setDoc(rref(admin, 'visitas', 'vis-lim-ofi'), visitaVecino('u-ana', 'vis-lim-ofi', { visitDate: dia, acompanantes: 8 })));
            await allowed('limites de los pases: otro dia vuelve a empezar', () => conCupo(ana, 'u-ana', 'vis-lim-5', 1, { acompanantes: 1, aPie: true }, otroDia));
            await allowed('limites de los pases: se quitan (sin limite)', () => setDoc(pcRef(admin), pc(admin, { maxAcompanantes: null, maxPasesDia: null })));
            await allowed('limites de los pases: sin limites el vecino genera pases como siempre (sin contador)', () => setDoc(rref(ana, 'visitas', 'vis-lim-libre'), visitaVecino('u-ana', 'vis-lim-libre', { visitDate: dia, acompanantes: 12 })));
        }
        await waitFor('panel del vecino: cada cambio queda en la bitacora', async () => {
            const snap = await getDocs(query(rcol(admin, 'bitacora'), where('collection', '==', 'vecino_config')));
            return snap.docs.filter((d) => d.data().docId === 'general').length >= 2;
        });
    }
    await denied('vecino: sin "contactos" no guarda sus contactos de emergencia', () => setDoc(rref(v35, 'emergencia', 'u-v35'), { userId: 'u-v35', contacts: [] }));
    await allowed('vecino: de siempre guarda sus contactos de emergencia', () => setDoc(rref(ana, 'emergencia', 'u-ana'), { userId: 'u-ana', contacts: [] }));
    await setDoc(rref(v36, 'vehiculos', 'veh-v36'), vehNuevo('veh-v36', 'u-v36'));
    await denied('vecino: sin "quitar vehiculos" no borra su vehiculo', () => deleteDoc(rref(v36, 'vehiculos', 'veh-v36')));
    await setDoc(rref(ana, 'vehiculos', 'veh-ana-q'), vehNuevo('veh-ana-q', 'u-ana'));
    await allowed('vecino: de siempre quita su vehiculo', () => deleteDoc(rref(ana, 'vehiculos', 'veh-ana-q')));

    // Ficha del vecino: el boton Editar de la ventana del vecino (usuarios.ficha) y "Mi ficha" del vecino (vecino.ficha)
    const gtMonth = new Date(Date.now() - 6 * 3600 * 1000).toISOString().slice(0, 7);
    const fichaRef = (c, id) => rref(c, 'finanzas_residentes', id);
    const fichaNueva = (id, extra = {}) => ({ id, feeFrom: gtMonth, createdAt: ts(), updated_at: ts(), nit: '1234567-8', ownerGroup: 'nit:12345678', direccion: 'Calle Inventada 1', ...extra });
    await createUserAs(admin, mkUser('u-v37', 'Vecino con ficha', 'vecino', { casa: 'Casa 37' }), 'PV037');
    await createUserAs(admin, mkUser('u-v38', 'Vecino sin ficha', 'vecino', { casa: 'Casa 38', privilegios: { 'vecino.ficha': false } }), 'PV038');
    await createUserAs(admin, mkUser('u-v39', 'Vecino para el operador', 'vecino', { casa: 'Casa 39' }), 'PV039');
    const v37 = await loginAs('PV037');
    const v38 = await loginAs('PV038');
    await allowed('vecino: cambia su telefono y su correo desde su ficha', () => updateDoc(uref(v37, 'u-v37'), { phone: '5555-3737', email: 'vecino37@ejemplo.test', updatedAt: ts() }));
    await denied('vecino: no cambia su casa desde su ficha', () => updateDoc(uref(v37, 'u-v37'), { casa: 'Casa 99' }));
    await denied('vecino: no cambia su nombre desde su ficha', () => updateDoc(uref(v37, 'u-v37'), { name: 'Otro nombre', phone: '5555-1111' }));
    await denied('vecino: no cambia su estado de pago', () => updateDoc(uref(v37, 'u-v37'), { paymentStatus: 'moroso', phone: '5555-1112' }));
    await denied('vecino: no cambia el telefono de otro vecino', () => updateDoc(uref(v37, 'u-v39'), { phone: '5555-0001' }));
    await denied('vecino: sin "su ficha" no cambia su telefono', () => updateDoc(uref(v38, 'u-v38'), { phone: '5555-3838' }));
    await denied('vecino: su ficha nueva se cobra desde este mes (no desde otro)', () => setDoc(fichaRef(v37, 'u-v37'), fichaNueva('u-v37', { feeFrom: '2030-01' })));
    await denied('vecino: su ficha nueva no lleva una fecha de alta adelantada', () => setDoc(fichaRef(v37, 'u-v37'), fichaNueva('u-v37', { createdAt: '2030-01-01T00:00:00.000Z' })));
    await denied('vecino: su ficha nueva no trae el agua del lote', () => setDoc(fichaRef(v37, 'u-v37'), fichaNueva('u-v37', { waterUnits: 0 })));
    await denied('vecino: no se une a los lotes de otro dueno a mano', () => setDoc(fichaRef(v37, 'u-v37'), fichaNueva('u-v37', { ownerGroup: 'nit:999' })));
    await denied('vecino: no crea la ficha de otro vecino', () => setDoc(fichaRef(v37, 'u-v39'), fichaNueva('u-v39')));
    await denied('vecino: sin "su ficha" no la crea', () => setDoc(fichaRef(v38, 'u-v38'), fichaNueva('u-v38')));
    await allowed('vecino: crea su ficha con los datos del propietario', () => setDoc(fichaRef(v37, 'u-v37'), fichaNueva('u-v37', { propietario: 'Duena Inventada', dpi: '1111222233334' })));
    await allowed('vecino: lee su ficha', () => getDoc(fichaRef(v37, 'u-v37')));
    await allowed('vecino: cambia su NIT y su direccion', () => updateDoc(fichaRef(v37, 'u-v37'), { nit: 'C/F', ownerGroup: '', direccion: 'Calle Inventada 2', updated_at: ts() }));
    await denied('vecino: no cambia el agua de su lote', () => updateDoc(fichaRef(v37, 'u-v37'), { waterUnits: 1, updated_at: ts() }));
    await denied('vecino: no cambia desde cuando se le cobra', () => updateDoc(fichaRef(v37, 'u-v37'), { feeFrom: '2030-01', updated_at: ts() }));
    await denied('vecino: no escribe las observaciones de la administracion', () => updateDoc(fichaRef(v37, 'u-v37'), { notes: 'Nota', updated_at: ts() }));
    await denied('vecino: no lee la ficha de otro vecino', () => getDoc(fichaRef(v37, 'u-v39')));
    await denied('vecino: sin "su ficha" no la lee', () => getDoc(fichaRef(v38, 'u-v38')));
    await denied('vecino: con su ficha no lee los movimientos del Sistema Financiero', () => getDocs(rcol(v37, 'finanzas_movimientos')));
    // Operadores: editar usuarios con y sin el boton Editar de la ficha (ninguno usa el Sistema Financiero)
    await createUserAs(admin, mkUser('u-opf', 'Operador con ficha', 'operador', { privilegios: { 'usuarios.panel': true, 'usuarios.ver': true, 'usuarios.editar': true } }), 'POPF1');
    await createUserAs(admin, mkUser('u-opn', 'Operador sin ficha', 'operador', { privilegios: { 'usuarios.panel': true, 'usuarios.ver': true, 'usuarios.editar': true, 'usuarios.ficha': false } }), 'POPN1');
    const opf = await loginAs('POPF1');
    const opn = await loginAs('POPN1');
    await allowed('ficha: con el boton Editar lee la ficha de un vecino', () => getDoc(fichaRef(opf, 'u-v37')));
    await allowed('ficha: con el boton Editar cambia los datos del propietario y las observaciones', () => updateDoc(fichaRef(opf, 'u-v37'), { propietario: 'Otra Duena', notes: 'Alquila', updated_at: ts() }));
    await denied('ficha: el boton Editar no cambia el agua del lote', () => updateDoc(fichaRef(opf, 'u-v37'), { waterUnits: 1, updated_at: ts() }));
    await denied('ficha: el boton Editar no finiquita', () => updateDoc(fichaRef(opf, 'u-v37'), { status: 'closed', updated_at: ts() }));
    await allowed('ficha: con el boton Editar crea la ficha de un vecino que no la tiene', () => setDoc(fichaRef(opf, 'u-v39'), fichaNueva('u-v39', { notes: 'Nueva' })));
    await denied('ficha: el boton Editar no lee los movimientos del Sistema Financiero', () => getDocs(rcol(opf, 'finanzas_movimientos')));
    await denied('ficha: sin el boton Editar no lee la ficha de un vecino', () => getDoc(fichaRef(opn, 'u-v37')));
    await denied('ficha: sin el boton Editar no cambia los datos del propietario', () => updateDoc(fichaRef(opn, 'u-v37'), { nit: '7654321', ownerGroup: 'nit:7654321', updated_at: ts() }));
    await allowed('ficha: sin el boton Editar sigue editando el usuario (las reglas de siempre)', () => updateDoc(uref(opn, 'u-v39'), { casa: 'Casa 39-B', updatedAt: ts() }));
    await allowed('ficha: el administrador lee y cambia la ficha', () => updateDoc(fichaRef(admin, 'u-v37'), { notes: 'Revisado', updated_at: ts() }));

    // Fiscalizador: un vecino con la plantilla del sistema (reportes en solo lectura)
    const fiscalOv = PRIV.toOverrides('vecino', PRIV.templateKeys(PRIV.templateById('sys-fiscalizador')));
    await allowed('admin crea a un vecino con la plantilla de fiscalizador', () => createUserAs(admin, mkUser('u-fis', 'Vecino fiscal', 'vecino', { casa: 'Casa 40', privilegios: fiscalOv }), 'PFIS1'));
    const fis = await loginAs('PFIS1');
    equal('fiscalizador: sigue siendo vecino y entra a su panel', [fis.login.role, fis.login.redirect], ['vecino', 'vecino.html']);
    equal('fiscalizador: la sesion trae sus diferencias con el rol', fis.login.session.privilegios, fiscalOv);
    await allowed('fiscalizador lee los usuarios', () => getDocs(rcol(fis, 'usuarios')));
    await allowed('fiscalizador lee las visitas de todos', () => getDocs(rcol(fis, 'visitas')));
    await allowed('fiscalizador lee los vehiculos', () => getDocs(rcol(fis, 'vehiculos')));
    await allowed('fiscalizador lee el historial de la camara', () => getDocs(rcol(fis, 'camera_logs')));
    await allowed('fiscalizador lee todos los mensajes', () => getDocs(rcol(fis, 'mensajes')));
    await allowed('fiscalizador lee los movimientos y los residentes del Sistema Financiero', async () => {
        await getDocs(rcol(fis, 'finanzas_movimientos'));
        await getDocs(rcol(fis, 'finanzas_residentes'));
        await getDoc(cfgRef(fis));
    });
    await denied('fiscalizador no lee los codigos de acceso', () => getDocs(query(collection(fis.db, 'codigos'), where('condominioId', '==', A))));
    await denied('fiscalizador no lee los contactos de emergencia', () => getDocs(rcol(fis, 'emergencia')));
    await denied('fiscalizador no lee las rutas ni el personal de rondas', async () => { await getDocs(rcol(fis, 'rondas_rutas')); });
    await denied('fiscalizador no lee las plantillas de privilegios', () => getDocs(rcol(fis, 'plantillas_privilegios')));
    await denied('fiscalizador no edita usuarios', () => updateDoc(uref(fis, 'u-ana'), { phone: '5555-0000' }));
    await denied('fiscalizador no crea usuarios', () => createUserAs(fis, mkUser('u-fis2', 'Otro', 'vecino', { casa: 'Casa 41' }), 'PFIS2'));
    await denied('fiscalizador no se cambia los privilegios', () => setPriv(fis, 'u-fis', {}));
    await denied('fiscalizador no crea visitas para otros', () => setDoc(rref(fis, 'visitas', 'vis-fis-x'), visitaVecino('u-ana', 'vis-fis-x')));
    await denied('fiscalizador no envia mensajes', () => setDoc(rref(fis, 'mensajes', 'msg-fis'), msgOne('msg-fis')));
    await denied('fiscalizador no registra pagos', () => setDoc(mref(fis, 'fis-in'), mv('fis-in', { type: 'income' })));
    await denied('fiscalizador no registra egresos', () => setDoc(mref(fis, 'fis-eg'), mv('fis-eg', { type: 'expense', resiId: null })));
    await denied('fiscalizador no crea cargos ni cuotas', () => setDoc(mref(fis, 'fis-ch'), mv('fis-ch', { type: 'charge', kind: 'extra' })));
    await denied('fiscalizador no anula movimientos', () => updateDoc(mref(fis, 'adm-in'), unannul()));
    await denied('fiscalizador no cambia la cuota', () => patchCfg(fis, { fee: 1 }));
    await denied('fiscalizador no cambia los datos de un residente', () => updateDoc(xref(fis, 'res-t1'), { dpi: '9', updated_at: ts() }));
    await denied('fiscalizador no borra nada', () => deleteDoc(mref(fis, 'adm-in')));
    // Lo suyo de vecino sigue funcionando
    await allowed('fiscalizador crea su propia visita', () => setDoc(rref(fis, 'visitas', 'vis-fis'), visitaVecino('u-fis', 'vis-fis')));
    await allowed('fiscalizador registra su propio vehiculo', () => setDoc(rref(fis, 'vehiculos', 'veh-fis'), vehNuevo('veh-fis', 'u-fis')));
    await allowed('fiscalizador usa su boton de panico', () => setDoc(rref(fis, 'alertas_panico', 'pan-fis'), panico('pan-fis', { userId: 'u-fis', userName: 'Vecino fiscal' })));
    await allowed('fiscalizador guarda sus contactos de emergencia', () => setDoc(rref(fis, 'emergencia', 'u-fis'), { userId: 'u-fis', contacts: [] }));

    // Privilegios y plantillas
    const plPriv = await opWith('u-ppr', 'PPPR1', 'Asigna privilegios', ['usuarios.privilegios']);
    const plTpl = await opWith('u-ppt', 'PPPT1', 'Asigna y gestiona plantillas', ['usuarios.privilegios', 'plantillas.gestionar']);
    const plantillaOp = { id: 'plt-op', condominioId: A, name: 'De prueba', role: 'operador', description: '', claves: ['usuarios.ver'], updatedAt: ts() };
    await allowed('plantillas: asignar privilegios lee las plantillas', () => getDocs(rcol(plPriv, 'plantillas_privilegios')));
    await denied('plantillas: asignar privilegios sin "gestionar plantillas" no las guarda', () => setDoc(rref(plPriv, 'plantillas_privilegios', 'plt-op'), plantillaOp));
    await allowed('plantillas: gestionar plantillas las guarda', () => setDoc(rref(plTpl, 'plantillas_privilegios', 'plt-op'), plantillaOp));
    await denied('plantillas: sin gestionarlas no las borra', () => deleteDoc(rref(plPriv, 'plantillas_privilegios', 'plt-op')));
    await allowed('plantillas: gestionar plantillas las borra', () => deleteDoc(rref(plTpl, 'plantillas_privilegios', 'plt-op')));
    await denied('plantillas: una accion suelta sin su paraguas no sirve', () => createUserAs(admin, mkUser('u-nope', 'Sin paraguas', 'operador', { privilegios: { 'plantillas.gestionar': true, 'usuarios.panel': true, 'usuarios.ver': true } }), 'PNOP1').then(async () => { const nope = await loginAs('PNOP1'); return setDoc(rref(nope, 'plantillas_privilegios', 'plt-nope'), { ...plantillaOp, id: 'plt-nope' }); }));

    // ───────── Revocacion inmediata ─────────
    console.log('\nRevocacion');
    await allowed('admin desactiva a un vecino', () => updateDoc(doc(admin.db, `condominios/${A}/usuarios/u-nuevo`), { active: false }));
    await denied('vecino desactivado pierde acceso al instante', () => getDoc(doc(nuevo.db, `condominios/${A}/usuarios/u-nuevo`)));
    equal('vecino desactivado no puede entrar', (await httpsCallable(nobody.functions, 'login')({ code: 'VN555' })).data.error, 'Usuario inactivo. Contacte al administrador.');
    await allowed('master suspende el condominio', () => updateDoc(doc(master.db, `condominios/${B}`), { active: false }));
    const lucia = await httpsCallable(nobody.functions, 'login')({ code: 'LL200' });
    equal('condominio suspendido no entra', lucia.data.error, 'El condominio no está activo');

    // ───────── Borrado de condominio ─────────
    console.log('\nBorrado de condominio');
    await denied('admin no elimina condominios', () => httpsCallable(admin.functions, 'deleteCondominio')({ condominioId: B, masterCode: seed.masterCode, confirmName: 'Residencial Los Olivos' }));
    // Eliminar un condominio vuelve a pedir la clave master y el nombre, aunque ya haya sesion master
    const rejectedWith = async (name, fn, codePart) => {
        try { await fn(); record(name, false, '-> se esperaba un rechazo y fue permitido'); }
        catch (e) { record(name, String(e.code || '').includes(codePart), `-> se esperaba ${codePart}, error: ${e.code || e.message}`); }
    };
    const deleteCondo = (data) => httpsCallable(master.functions, 'deleteCondominio')(data);
    await rejectedWith('el master sin clave master no elimina', () => deleteCondo({ condominioId: C, confirmName: 'Condominio Sin Servicio' }), 'permission-denied');
    await rejectedWith('el master con una clave incorrecta no elimina', () => deleteCondo({ condominioId: C, masterCode: 'ZZZZZZ', confirmName: 'Condominio Sin Servicio' }), 'permission-denied');
    await rejectedWith('con la clave correcta pero otro nombre no elimina', () => deleteCondo({ condominioId: C, masterCode: seed.masterCode, confirmName: 'Otro Condominio' }), 'failed-precondition');
    await rejectedWith('sin el nombre tampoco', () => deleteCondo({ condominioId: C, masterCode: seed.masterCode }), 'failed-precondition');
    await rejectedWith('un condominio que no existe se avisa', () => deleteCondo({ condominioId: 'no-existe', masterCode: seed.masterCode, confirmName: 'x' }), 'not-found');
    equal('nada se borro con los intentos rechazados', (await getDocs(collection(master.db, 'condominios'))).size, 3);
    await allowed('master elimina condominio con su clave y el nombre (sin importar acentos ni mayusculas)', async () => {
        const result = await deleteCondo({ condominioId: C, masterCode: seed.masterCode, confirmName: ' condominio SIN servicio ' });
        if (!result.data.success) throw new Error('sin exito');
    });
    const left = await getDocs(collection(master.db, 'condominios'));
    equal('quedan 2 condominios', left.size, 2);
    const orphanCodes = await getDocs(query(collection(master.db, 'codigos'), where('condominioId', '==', C)));
    equal('sus codigos se eliminan', orphanCodes.size, 0);
    const orphanUsers = await getDocs(collection(master.db, `condominios/${C}/usuarios`));
    equal('sus usuarios se eliminan', orphanUsers.size, 0);

    // Cinco claves master incorrectas seguidas bloquean el borrado un rato, aunque despues se escriba la correcta
    let purgeBlocked = null;
    for (let i = 0; i < 7; i++) {
        try { await deleteCondo({ condominioId: B, masterCode: `MALA${i}`, confirmName: 'Residencial Los Olivos' }); } catch (e) {
            if (String(e.code || '').includes('resource-exhausted')) { purgeBlocked = i; break; }
        }
    }
    record('la clave master incorrecta repetida bloquea el borrado de condominios', purgeBlocked !== null && purgeBlocked <= 6, `-> bloqueo en el intento ${purgeBlocked}`);
    await rejectedWith('bloqueado, ni la clave correcta elimina', () => deleteCondo({ condominioId: B, masterCode: seed.masterCode, confirmName: 'Residencial Los Olivos' }), 'resource-exhausted');
    equal('el condominio sigue despues del bloqueo', (await getDocs(collection(master.db, 'condominios'))).size, 2);

    // ───────── Nombre del condominio ─────────
    // Solo el programador lo cambia, con la clave master (renameCondominio); las reglas no dejan cambiarlo directo
    console.log('\nNombre del condominio');
    const renameCondoCall = (c, data) => httpsCallable(c.functions, 'renameCondominio')(data);
    const condoDocA = async () => (await getDoc(doc(master.db, `condominios/${A}`))).data();
    const originalNameA = (await condoDocA()).name;
    const oikosSettingsA = (c) => doc(c.db, `condominios/${A}/finanzas_config/oikos_settings`);
    await denied('ni el master cambia el nombre directo desde el navegador', () => updateDoc(doc(master.db, `condominios/${A}`), { name: 'Nombre Directo' }));
    await denied('ni las marcas del cambio de nombre', () => updateDoc(doc(master.db, `condominios/${A}`), { previousName: 'x' }));
    await allowed('el master sigue cambiando lo demas del condominio', () => updateDoc(doc(master.db, `condominios/${A}`), { hasQR: true }));
    await rejectedWith('el admin no cambia el nombre ni con la clave master', () => renameCondoCall(admin, { condominioId: A, newName: 'Nombre del Admin', masterCode: seed.masterCode }), 'permission-denied');
    await rejectedWith('el master sin la clave master no cambia el nombre', () => renameCondoCall(master, { condominioId: A, newName: 'Nombre Sin Clave' }), 'permission-denied');
    await rejectedWith('ni con una clave incorrecta', () => renameCondoCall(master, { condominioId: A, newName: 'Nombre Clave Mala', masterCode: 'ZZZZZZ' }), 'permission-denied');
    await rejectedWith('un nombre de menos de 3 letras se rechaza', () => renameCondoCall(master, { condominioId: A, newName: ' AB ', masterCode: seed.masterCode }), 'invalid-argument');
    await rejectedWith('un condominio que no existe se avisa al cambiar el nombre', () => renameCondoCall(master, { condominioId: 'no-existe', newName: 'Nombre Valido', masterCode: seed.masterCode }), 'not-found');
    equal('con los intentos rechazados el nombre no cambio', (await condoDocA()).name, originalNameA);
    await denied('OIKOS no guarda un nombre distinto al del condominio', () => setDoc(oikosSettingsA(admin), { name: 'Nombre Inventado' }, { merge: true }));
    await allowed('OIKOS si guarda el nombre oficial (lo escribe al abrir)', () => setDoc(oikosSettingsA(admin), { name: originalNameA }, { merge: true }));
    await allowed('el master cambia el nombre con su clave', async () => {
        const result = await renameCondoCall(master, { condominioId: A, newName: '  Residencial   Prueba Renombrada ', masterCode: seed.masterCode });
        if (!result.data.changed || result.data.name !== 'Residencial Prueba Renombrada') throw new Error(JSON.stringify(result.data));
    });
    const renamed = await condoDocA();
    equal('el nombre nuevo queda en el condominio (sin espacios de mas) y guarda el de antes', [renamed.name, renamed.previousName, typeof renamed.renamedAt], ['Residencial Prueba Renombrada', originalNameA, 'string']);
    equal('y en la configuracion del Sistema Financiero', (await getDoc(oikosSettingsA(admin))).data().name, 'Residencial Prueba Renombrada');
    await denied('OIKOS ya no puede volver a poner el nombre viejo', () => setDoc(oikosSettingsA(admin), { name: originalNameA }, { merge: true }));
    equal('el mismo nombre no cambia nada', (await renameCondoCall(master, { condominioId: A, newName: 'Residencial Prueba Renombrada', masterCode: seed.masterCode })).data.changed, false);
    await allowed('y vuelve al nombre de antes', () => renameCondoCall(master, { condominioId: A, newName: originalNameA, masterCode: seed.masterCode }));
    equal('el condominio tiene otra vez su nombre', (await condoDocA()).name, originalNameA);

    // ───────── Nombre del administrador ─────────
    // Igual que el del condominio: solo el programador, con la clave master (renameAdmin)
    console.log('\nNombre del administrador');
    const renameAdminCall = (c, data) => httpsCallable(c.functions, 'renameAdmin')(data);
    const adminIdA = admin.login.user.id;
    const anaId = ana.login.user.id;
    const adminDocA = async () => (await getDoc(doc(master.db, `condominios/${A}/usuarios/${adminIdA}`))).data();
    const originalAdminName = (await adminDocA()).name;
    await denied('ni el master cambia el nombre de un administrador directo', () => updateDoc(doc(master.db, `condominios/${A}/usuarios/${adminIdA}`), { name: 'Nombre Directo' }));
    await denied('ni el propio administrador cambia su nombre', () => updateDoc(doc(admin.db, `condominios/${A}/usuarios/${adminIdA}`), { name: 'Mi Nombre Nuevo' }));
    await allowed('el master sigue cambiando lo demas del administrador', () => updateDoc(doc(master.db, `condominios/${A}/usuarios/${adminIdA}`), { phone: '+50255550000' }));
    await allowed('el nombre de un vecino se sigue cambiando como siempre', async () => {
        const before = (await getDoc(doc(master.db, `condominios/${A}/usuarios/${anaId}`))).data().name;
        await updateDoc(doc(admin.db, `condominios/${A}/usuarios/${anaId}`), { name: before + ' X' });
        await updateDoc(doc(admin.db, `condominios/${A}/usuarios/${anaId}`), { name: before });
    });
    await rejectedWith('el administrador no usa la funcion ni con la clave master', () => renameAdminCall(admin, { condominioId: A, userId: adminIdA, newName: 'Otro Admin', masterCode: seed.masterCode }), 'permission-denied');
    await rejectedWith('el master sin la clave master no cambia el nombre del administrador', () => renameAdminCall(master, { condominioId: A, userId: adminIdA, newName: 'Otro Admin' }), 'permission-denied');
    await rejectedWith('ni con una clave incorrecta (administrador)', () => renameAdminCall(master, { condominioId: A, userId: adminIdA, newName: 'Otro Admin', masterCode: 'ZZZZZZ' }), 'permission-denied');
    await rejectedWith('la funcion solo cambia administradores (no un vecino)', () => renameAdminCall(master, { condominioId: A, userId: anaId, newName: 'Otro Nombre', masterCode: seed.masterCode }), 'failed-precondition');
    await rejectedWith('un usuario que no existe se avisa', () => renameAdminCall(master, { condominioId: A, userId: 'no-existe', newName: 'Otro Nombre', masterCode: seed.masterCode }), 'not-found');
    equal('con los intentos rechazados el nombre del administrador no cambio', (await adminDocA()).name, originalAdminName);
    await allowed('el master cambia el nombre del administrador con su clave', async () => {
        const result = await renameAdminCall(master, { condominioId: A, userId: adminIdA, newName: '  Administrador   Renombrado ', masterCode: seed.masterCode });
        if (!result.data.changed || result.data.name !== 'Administrador Renombrado') throw new Error(JSON.stringify(result.data));
    });
    const renamedAdmin = await adminDocA();
    equal('el nombre nuevo queda (sin espacios de mas) y guarda el de antes', [renamedAdmin.name, renamedAdmin.previousName, typeof renamedAdmin.renamedAt, renamedAdmin.role], ['Administrador Renombrado', originalAdminName, 'string', 'admin']);
    equal('el administrador sigue entrando con su mismo codigo', (await httpsCallable(nobody.functions, 'login')({ code: 'VF100' })).data.user?.name, 'Administrador Renombrado');
    await allowed('y vuelve a su nombre de antes', () => renameAdminCall(master, { condominioId: A, userId: adminIdA, newName: originalAdminName, masterCode: seed.masterCode }));
    equal('el administrador tiene otra vez su nombre', (await adminDocA()).name, originalAdminName);

    // ───────── Recordatorios por WhatsApp a todos (el servidor manda; aqui se prueban las llamadas y las reglas) ─────────
    // Quien manda es el WhatsApp de mentira del emulador (provider simulado). Lo que se manda de verdad se prueba en
    // test-recordatorios.mjs; aqui: quien puede llamar, quien puede leer el avance y que nadie escribe a mano.
    console.log('\nRecordatorios por WhatsApp');
    const remStart = (c, data) => httpsCallable(c.functions, 'startReminderCampaign')(data);
    const remControl = (c, data) => httpsCallable(c.functions, 'controlReminderCampaign')(data);
    const remTest = (c, data) => httpsCallable(c.functions, 'sendReminderTest')(data);
    const remVecinoId = ana.login.user.id;
    const remItems = [{ residentId: remVecinoId, text: 'Hola Ana, aviso de prueba' }];
    await denied('un vecino no inicia envios por WhatsApp', () => remStart(ana, { mode: 'varios', items: remItems }));
    await denied('el auditor tampoco', () => remStart(auditor, { mode: 'varios', items: remItems }));
    await denied('sin sesion no se llama', () => remStart(nobody, { mode: 'varios', items: remItems }));
    await denied('el vecino no manda mensajes de prueba', () => remTest(ana, { phone: '5555-1111', text: 'hola' }));
    const remResult = await remStart(admin, { mode: 'varios', items: [...remItems, { residentId: 'no-existe', text: 'x' }] });
    equal('el administrador inicia un envio (un residente valido y uno que no existe)', [remResult.data.total, remResult.data.pending, remResult.data.skipped], [2, 1, 1]);
    await rejectedWith('con un envio en curso no se inicia otro', () => remStart(admin, { mode: 'varios', items: remItems }), 'failed-precondition');
    const remCol = collection(admin.db, `condominios/${A}/recordatorios_envios`);
    equal('el administrador ve el avance', (await getDocs(remCol)).docs.map((d) => [d.data().status, d.data().pending, d.data().createdBy.id]), [['running', 1, adminIdA]]);
    equal('y a quien se le manda (sin telefonos completos)', (await getDocs(collection(admin.db, `condominios/${A}/recordatorios_envios/${remResult.data.id}/destinatarios`))).docs.map((d) => [d.id, d.data().status, d.data().phoneTail]).sort(), [[remVecinoId, 'pending', '5678'], ['no-existe', 'skipped', '']].sort());
    await denied('el vecino no lee los envios', () => getDocs(collection(ana.db, `condominios/${A}/recordatorios_envios`)));
    await denied('el auditor no lee los envios', () => getDocs(collection(auditor.db, `condominios/${A}/recordatorios_envios`)));
    await denied('nadie escribe un envio a mano (ni el administrador)', () => setDoc(doc(admin.db, `condominios/${A}/recordatorios_envios/falso`), { status: 'done' }));
    await denied('ni cambia uno existente', () => updateDoc(doc(admin.db, `condominios/${A}/recordatorios_envios/${remResult.data.id}`), { status: 'done' }));
    await denied('ni el master escribe un envio directo', () => updateDoc(doc(master.db, `condominios/${A}/recordatorios_envios/${remResult.data.id}`), { sent: 99 }));
    await denied('ni sus destinatarios', () => updateDoc(doc(admin.db, `condominios/${A}/recordatorios_envios/${remResult.data.id}/destinatarios/${remVecinoId}`), { status: 'sent' }));
    await denied('la cola de envios no se toca desde el navegador', () => getDocs(collection(admin.db, 'colas_envios')));
    await denied('el vecino no pausa un envio', () => remControl(ana, { campaignId: remResult.data.id, action: 'pause' }));
    equal('el administrador pausa el envio', (await remControl(admin, { campaignId: remResult.data.id, action: 'pause' })).data.status, 'paused');
    equal('y se ve en pausa, con la hora', (await getDoc(doc(admin.db, `condominios/${A}/recordatorios_envios/${remResult.data.id}`))).data().status, 'paused');
    await rejectedWith('con un envio en pausa tampoco se inicia otro', () => remStart(admin, { mode: 'varios', items: remItems }), 'failed-precondition');
    await denied('el vecino no continua un envio', () => remControl(ana, { campaignId: remResult.data.id, action: 'resume' }));
    equal('el administrador continua el envio', (await remControl(admin, { campaignId: remResult.data.id, action: 'resume' })).data.status, 'running');
    await denied('el vecino no cancela un envio', () => remControl(ana, { campaignId: remResult.data.id, action: 'cancel' }));
    equal('el administrador cancela el envio', (await remControl(admin, { campaignId: remResult.data.id, action: 'cancel' })).data.status, 'canceled');
    equal('y queda cancelado', (await getDoc(doc(admin.db, `condominios/${A}/recordatorios_envios/${remResult.data.id}`))).data().status, 'canceled');
    await rejectedWith('un envio inexistente se avisa', () => remControl(admin, { campaignId: 'nada', action: 'cancel' }), 'not-found');
    // Estado de la conexion de WhatsApp (lo que OIKOS muestra arriba de los botones de enviar)
    const remStatus = (c, data) => httpsCallable(c.functions, 'checkWhatsAppConnection')(data);
    await denied('un vecino no consulta la conexion de WhatsApp', () => remStatus(ana, {}));
    await denied('el auditor tampoco', () => remStatus(auditor, {}));
    await denied('sin sesion no se llama', () => remStatus(nobody, {}));
    const remConnResult = (await remStatus(admin, {})).data;
    equal('el administrador ve que WhatsApp esta conectado (simulado en el emulador)', [remConnResult.configured, remConnResult.connected, remConnResult.state, remConnResult.message], [true, true, 'simulado', '']);
    // Que llego de verdad (UltraMsg) y reenviar solo a los que no recibieron
    const remReconcile = (c, data) => httpsCallable(c.functions, 'reconcileReminderCampaign')(data);
    const remResend = (c, data) => httpsCallable(c.functions, 'resendReminderCampaign')(data);
    await denied('un vecino no comprueba entregas', () => remReconcile(ana, { campaignId: remResult.data.id }));
    await denied('el auditor tampoco', () => remReconcile(auditor, { campaignId: remResult.data.id }));
    await denied('sin sesion no se llama', () => remReconcile(nobody, { campaignId: remResult.data.id }));
    await denied('un vecino no reenvia', () => remResend(ana, { campaignId: remResult.data.id }));
    await rejectedWith('con el WhatsApp simulado del emulador no se puede comprobar (solo con UltraMsg)', () => remReconcile(admin, { campaignId: remResult.data.id }), 'failed-precondition');
    await rejectedWith('antes de comprobar no se reenvia', () => remResend(admin, { campaignId: remResult.data.id }), 'failed-precondition');
    await rejectedWith('un envio inexistente se avisa', () => remReconcile(admin, { campaignId: 'nada' }), 'not-found');
    equal('el administrador manda un mensaje de prueba (WhatsApp simulado)', (await remTest(admin, { phone: '5555-1111', text: '(Mensaje de prueba) hola' })).data.sent, true);
    await rejectedWith('la prueba pide un telefono completo', () => remTest(admin, { phone: '12', text: 'hola' }), 'invalid-argument');
    // Los privilegios se aplican: sin finanzas.residentes_contactar el administrador tampoco puede
    await updateDoc(doc(master.db, `condominios/${A}/usuarios/${adminIdA}`), { privilegios: { 'finanzas.residentes_contactar': false } });
    await denied('sin el privilegio de recordatorios ni el administrador inicia envios', () => remStart(admin, { mode: 'varios', items: remItems }));
    await denied('ni lee los envios', () => getDocs(remCol));
    await denied('ni consulta la conexion de WhatsApp', () => remStatus(admin, {}));
    await denied('ni comprueba entregas', () => remReconcile(admin, { campaignId: remResult.data.id }));
    await denied('ni reenvia', () => remResend(admin, { campaignId: remResult.data.id }));
    await updateDoc(doc(master.db, `condominios/${A}/usuarios/${adminIdA}`), { privilegios: {} });
    await allowed('con el privilegio otra vez, vuelve a poder', () => remStart(admin, { mode: 'varios', items: remItems }));
    await remControl(admin, { campaignId: (await getDocs(query(remCol, where('status', '==', 'running')))).docs[0].id, action: 'cancel' });
    // Un residente, al instante (boton Enviar de la fila y Contactar)
    const remOne = (c, data) => httpsCallable(c.functions, 'sendReminderOne')(data);
    await denied('un vecino no envia mensajes a otros residentes', () => remOne(ana, { residentId: remVecinoId, text: 'hola' }));
    await denied('el auditor tampoco', () => remOne(auditor, { residentId: remVecinoId, text: 'hola' }));
    await denied('sin sesion no se llama', () => remOne(nobody, { residentId: remVecinoId, text: 'hola' }));
    const oneResult = await remOne(admin, { residentId: remVecinoId, text: 'Hola Ana, aviso directo', mode: 'varios' });
    equal('el administrador envia a un residente (WhatsApp simulado) y dice a que telefono (solo el final)', [oneResult.data.sent, oneResult.data.channel, oneResult.data.phoneTail], [true, 'SIMULADO', '5678']);
    await rejectedWith('a un usuario que no es vecino no se le envia', () => remOne(admin, { residentId: adminIdA, text: 'hola' }), 'failed-precondition');
    await rejectedWith('un mensaje vacio se rechaza', () => remOne(admin, { residentId: remVecinoId, text: ' ' }), 'invalid-argument');
    const oneLog = await getDocs(collection(admin.db, `condominios/${A}/recordatorios_individuales`));
    equal('queda anotado y el administrador lo ve (sin el telefono completo)', oneLog.docs.map((d) => [d.data().status, d.data().residentId === remVecinoId, d.data().phoneTail, JSON.stringify(d.data()).includes('55555678')]), [['sent', true, '5678', false]]);
    await denied('el vecino no lee ese registro', () => getDocs(collection(ana.db, `condominios/${A}/recordatorios_individuales`)));
    await denied('nadie escribe ese registro a mano', () => setDoc(doc(admin.db, `condominios/${A}/recordatorios_individuales/falso`), { status: 'sent' }));
    await updateDoc(doc(master.db, `condominios/${A}/usuarios/${adminIdA}`), { privilegios: { 'finanzas.residentes_contactar': false } });
    await denied('sin el privilegio de recordatorios tampoco envia a un residente', () => remOne(admin, { residentId: remVecinoId, text: 'hola' }));
    await updateDoc(doc(master.db, `condominios/${A}/usuarios/${adminIdA}`), { privilegios: {} });
    // La clave de acceso de un vecino (Enviar clave de acceso de OIKOS): el servidor la lee y arma el mensaje; pide ademas ver las claves
    const remCode = (c, data) => httpsCallable(c.functions, 'sendAccessCode')(data);
    const codeSent = await remCode(admin, { residentId: remVecinoId, code: 'INVENTADA' });
    equal('el administrador manda la clave de acceso de un vecino a su telefono (WhatsApp simulado)', [codeSent.data.sent, codeSent.data.channel, codeSent.data.phoneTail], [true, 'SIMULADO', '5678']);
    const codeLog = (await getDocs(collection(admin.db, `condominios/${A}/recordatorios_individuales`))).docs.map((d) => d.data()).filter((x) => x.mode === 'clave');
    const vecinoCodes = (await getDocs(query(collection(admin.db, 'codigos'), where('condominioId', '==', A), where('role', '==', 'vecino')))).docs.filter((d) => d.data().userId === remVecinoId).map((d) => d.id);
    equal('queda anotado que se mando la clave, sin la clave', [codeLog.length, vecinoCodes.length > 0, vecinoCodes.some((c) => JSON.stringify(codeLog).includes(c))], [1, true, false]);
    await denied('un vecino no manda claves', () => remCode(ana, { residentId: remVecinoId }));
    await denied('el auditor tampoco', () => remCode(auditor, { residentId: remVecinoId }));
    await denied('sin sesion tampoco', () => remCode(nobody, { residentId: remVecinoId }));
    await rejectedWith('la clave de un administrador no se manda por aqui', () => remCode(admin, { residentId: adminIdA }), 'failed-precondition');
    await updateDoc(doc(master.db, `condominios/${A}/usuarios/${adminIdA}`), { privilegios: { 'usuarios.codigos': false } });
    await denied('sin "Ver y cambiar codigos de acceso" no la manda, aunque tenga recordatorios', () => remCode(admin, { residentId: remVecinoId }));
    await updateDoc(doc(master.db, `condominios/${A}/usuarios/${adminIdA}`), { privilegios: { 'finanzas.residentes_contactar': false } });
    await denied('ni sin el privilegio de recordatorios, aunque vea las claves', () => remCode(admin, { residentId: remVecinoId }));
    await updateDoc(doc(master.db, `condominios/${A}/usuarios/${adminIdA}`), { privilegios: {} });

    // ───────── Actualizacion de datos de los vecinos (portal del vecino > Mis datos; lista del administrador) ─────────
    // El vecino confirma o corrige su lote, telefono, correo, NIT y DPI y eso queda en actualizaciones_datos SIN tocar la base; la
    // administracion (usuarios.actualizaciones) la aplica o la rechaza. Lo que se prueba aqui son las reglas.
    console.log('\nActualizacion de datos de los vecinos');
    await createUserAs(admin, mkUser('u-act1', 'Vecino Actualiza Uno', 'vecino', { casa: 'Casa 70' }), 'PAC01');
    await createUserAs(admin, mkUser('u-act2', 'Vecino Actualiza Dos', 'vecino', { casa: 'Casa 71' }), 'PAC02');
    await createUserAs(admin, mkUser('u-act3', 'Vecino Sin Ficha', 'vecino', { casa: 'Casa 72', privilegios: { 'vecino.ficha': false } }), 'PAC03');
    const act1 = await loginAs('PAC01');
    const act2 = await loginAs('PAC02');
    const act3 = await loginAs('PAC03');
    const actRef = (c, id) => rref(c, 'actualizaciones_datos', id);
    const actDoc = (uid, extra = {}) => ({
        userId: uid, condominioId: A, name: 'Vecino Actualiza', casa: 'Casa 70', status: 'pendiente', origin: 'primer-ingreso',
        current: { casa: 'Casa 70', phone: '', email: '', nit: '', dpi: '', propietario: '', direccion: '' },
        proposed: { casa: 'Casa 70', phone: '5555-7070', email: '', nit: 'C/F', dpi: '2345678901234', propietario: '', direccion: '' },
        changed: ['phone', 'nit', 'dpi'], sinCambios: false, noNit: true, noDpi: false, createdAt: ts(), ...extra
    });
    const review = (extra = {}) => ({ at: ts(), byId: adminIdA, byName: 'Fernando López', applied: ['phone'], note: '', ...extra });
    // El vecino crea la suya
    await allowed('vecino: envia sus datos (queda pendiente)', () => setDoc(actRef(act1, 'req-act1'), actDoc('u-act1')));
    await denied('vecino: no envia datos a nombre de otro vecino', () => setDoc(actRef(act1, 'req-otro'), actDoc('u-act2')));
    await denied('vecino: su solicitud no nace aplicada ni rechazada', () => setDoc(actRef(act1, 'req-aplicada'), actDoc('u-act1', { status: 'aplicada' })));
    await denied('vecino: no trae la revision ya escrita', () => setDoc(actRef(act1, 'req-revisada'), actDoc('u-act1', { review: review() })));
    await denied('vecino: no manda campos de mas', () => setDoc(actRef(act1, 'req-extra'), actDoc('u-act1', { rol: 'admin' })));
    await denied('vecino: el origen es uno de los dos conocidos', () => setDoc(actRef(act1, 'req-origen'), actDoc('u-act1', { origin: 'otro' })));
    await denied('vecino: en otro condominio no', () => setDoc(actRef(act1, 'req-condo'), actDoc('u-act1', { condominioId: 'condo-los-olivos' })));
    await denied('vecino: un telefono enorme no pasa', () => setDoc(actRef(act1, 'req-largo'), actDoc('u-act1', { proposed: { casa: 'Casa 70', phone: '5'.repeat(41) } })));
    await denied('vecino: un dato que no existe no pasa', () => setDoc(actRef(act1, 'req-campo'), actDoc('u-act1', { proposed: { casa: 'Casa 70', saldo: '0' } })));
    await denied('vecino: lo propuesto debe ser un mapa', () => setDoc(actRef(act1, 'req-mapa'), actDoc('u-act1', { proposed: 'hola' })));
    await denied('vecino: sin su ficha no envia datos', () => setDoc(actRef(act3, 'req-act3'), actDoc('u-act3')));
    await denied('sin sesion no se envia nada', () => setDoc(actRef(nobody, 'req-anon'), actDoc('u-act1')));
    // Quien la ve
    await allowed('vecino: ve las suyas', () => getDocs(query(rcol(act1, 'actualizaciones_datos'), where('userId', '==', 'u-act1'))));
    await allowed('vecino: lee la suya por su id', () => getDoc(actRef(act1, 'req-act1')));
    await denied('vecino: no ve las de otro vecino', () => getDocs(query(rcol(act2, 'actualizaciones_datos'), where('userId', '==', 'u-act1'))));
    await denied('vecino: no lee la de otro vecino por su id', () => getDoc(actRef(act2, 'req-act1')));
    await denied('vecino: no lista todas', () => getDocs(rcol(act1, 'actualizaciones_datos')));
    await denied('vecino: sin su ficha no ve ni las suyas', () => getDocs(query(rcol(act3, 'actualizaciones_datos'), where('userId', '==', 'u-act3'))));
    await denied('el guardia no las ve', () => getDocs(rcol(guard, 'actualizaciones_datos')));
    await denied('el auditor tampoco (ve usuarios, pero esto trae NIT y DPI)', () => getDocs(rcol(auditor, 'actualizaciones_datos')));
    await allowed('el administrador ve la lista', async () => { const snap = await getDocs(rcol(admin, 'actualizaciones_datos')); if (!snap.docs.some((d) => d.id === 'req-act1')) throw new Error('falta la solicitud'); });
    await allowed('el master tambien la ve', () => getDocs(rcol(master, 'actualizaciones_datos')));
    // El vecino la corrige o la cancela mientras este pendiente
    await allowed('vecino: corrige lo que envio mientras esta pendiente', () => updateDoc(actRef(act1, 'req-act1'), { proposed: { casa: 'Casa 70', phone: '5555-7071', email: 'v1@ejemplo.test', nit: 'C/F', dpi: '2345678901234', propietario: '', direccion: '' }, changed: ['phone', 'email', 'nit', 'dpi'], updatedAt: ts() }));
    await denied('vecino: no se la aplica a si mismo', () => updateDoc(actRef(act1, 'req-act1'), { status: 'aplicada' }));
    await denied('vecino: no escribe la revision', () => updateDoc(actRef(act1, 'req-act1'), { review: review() }));
    await denied('vecino: no cambia a quien pertenece', () => updateDoc(actRef(act1, 'req-act1'), { userId: 'u-act2' }));
    await denied('vecino: no corrige la de otro vecino', () => updateDoc(actRef(act2, 'req-act1'), { updatedAt: ts() }));
    // La administracion la revisa
    await denied('administrador: no cambia lo que el vecino escribio', () => updateDoc(actRef(admin, 'req-act1'), { proposed: { casa: 'Casa 99' }, status: 'aplicada', review: review() }));
    await denied('administrador: la revision va a su nombre (no a nombre de otro)', () => updateDoc(actRef(admin, 'req-act1'), { status: 'aplicada', review: review({ byId: 'u-act2' }) }));
    await denied('administrador: no la deja en otro estado', () => updateDoc(actRef(admin, 'req-act1'), { status: 'cancelada', review: review() }));
    await denied('administrador: la revision lleva su mapa', () => updateDoc(actRef(admin, 'req-act1'), { status: 'aplicada', review: 'listo' }));
    await denied('administrador: el motivo no pasa de 300 letras', () => updateDoc(actRef(admin, 'req-act1'), { status: 'rechazada', review: review({ note: 'x'.repeat(301) }) }));
    await denied('vecino: no se mete en la revision de otro', () => updateDoc(actRef(act2, 'req-act1'), { status: 'aplicada', review: review() }));
    // Aplicar de verdad: con las reglas de siempre el administrador cambia al vecino y su ficha, y marca la solicitud
    await allowed('administrador: aplica el telefono, el correo y el lote en el vecino', () => updateDoc(uref(admin, 'u-act1'), { phone: '5555-7071', email: 'v1@ejemplo.test', casa: 'Casa 70-B', updatedAt: ts() }));
    await allowed('administrador: aplica el NIT y el DPI en la ficha del vecino', () => setDoc(fichaRef(admin, 'u-act1'), fichaNueva('u-act1', { nit: 'C/F', ownerGroup: '', dpi: '2345678901234' }), { merge: true }));
    await allowed('administrador: la marca aplicada, a su nombre', () => updateDoc(actRef(admin, 'req-act1'), { status: 'aplicada', review: review({ applied: ['phone', 'email', 'nit', 'dpi'] }) }));
    equal('la solicitud queda aplicada con quien y cuando, y lo que el vecino escribio no cambia', await (async () => { const d = (await getDoc(actRef(admin, 'req-act1'))).data(); return [d.status, d.review.byId === adminIdA, d.review.applied, d.proposed.phone, d.userId]; })(), ['aplicada', true, ['phone', 'email', 'nit', 'dpi'], '5555-7071', 'u-act1']);
    equal('y el vecino tiene sus datos nuevos', await (async () => { const d = (await getDoc(uref(admin, 'u-act1'))).data(); return [d.phone, d.casa]; })(), ['5555-7071', 'Casa 70-B']);
    await denied('vecino: ya revisada, no la corrige', () => updateDoc(actRef(act1, 'req-act1'), { updatedAt: ts() }));
    await denied('vecino: ya revisada, no la cancela', () => updateDoc(actRef(act1, 'req-act1'), { status: 'cancelada' }));
    await denied('administrador: una ya aplicada no se revisa otra vez', () => updateDoc(actRef(admin, 'req-act1'), { status: 'rechazada', review: review({ note: 'otra vez' }) }));
    await allowed('vecino: ve que la aplicaron', async () => { const d = (await getDoc(actRef(act1, 'req-act1'))).data(); if (d.status !== 'aplicada') throw new Error(d.status); });
    // Rechazar y cancelar
    await allowed('vecino dos: envia sus datos', () => setDoc(actRef(act2, 'req-act2'), actDoc('u-act2', { origin: 'mis-datos', name: 'Vecino Actualiza Dos', casa: 'Casa 71' })));
    await allowed('administrador: la rechaza con su motivo', () => updateDoc(actRef(admin, 'req-act2'), { status: 'rechazada', review: review({ applied: [], note: 'El DPI no coincide con el de la escritura.' }) }));
    equal('el vecino ve el motivo del rechazo', await (async () => { const d = (await getDoc(actRef(act2, 'req-act2'))).data(); return [d.status, d.review.note]; })(), ['rechazada', 'El DPI no coincide con el de la escritura.']);
    await allowed('vecino dos: envia otra vez (una nueva, la anterior queda)', () => setDoc(actRef(act2, 'req-act2b'), actDoc('u-act2', { origin: 'mis-datos' })));
    await allowed('vecino dos: cancela la que aun esta pendiente', () => updateDoc(actRef(act2, 'req-act2b'), { status: 'cancelada', updatedAt: ts() }));
    equal('la lista del vecino trae las dos, con sus estados', await (async () => { const snap = await getDocs(query(rcol(act2, 'actualizaciones_datos'), where('userId', '==', 'u-act2'))); return snap.docs.map((d) => [d.id, d.data().status]).sort(); })(), [['req-act2', 'rechazada'], ['req-act2b', 'cancelada']]);
    // Nada se borra
    await denied('vecino: no borra su solicitud', () => deleteDoc(actRef(act2, 'req-act2')));
    await denied('administrador: no borra solicitudes', () => deleteDoc(actRef(admin, 'req-act1')));
    await denied('ni el master las borra', () => deleteDoc(actRef(master, 'req-act1')));
    // Sin el privilegio, el administrador no las ve ni las aplica
    await allowed('(sin el privilegio) el vecino uno envia otra', () => setDoc(actRef(act1, 'req-act1b'), actDoc('u-act1', { origin: 'mis-datos' })));
    await updateDoc(doc(master.db, `condominios/${A}/usuarios/${adminIdA}`), { privilegios: { 'usuarios.actualizaciones': false } });
    await denied('administrador sin el privilegio: no ve la lista', () => getDocs(rcol(admin, 'actualizaciones_datos')));
    await denied('administrador sin el privilegio: no la aplica', () => updateDoc(actRef(admin, 'req-act1b'), { status: 'aplicada', review: review() }));
    await updateDoc(doc(master.db, `condominios/${A}/usuarios/${adminIdA}`), { privilegios: {} });
    await allowed('administrador: con su privilegio de vuelta, la rechaza', () => updateDoc(actRef(admin, 'req-act1b'), { status: 'rechazada', review: review({ applied: [], note: 'Prueba.' }) }));

    // ───────── Limite de intentos ─────────
    console.log('\nLimite de intentos');
    let blocked = null;
    // El limite es 30 intentos por IP cada 15 minutos (todo un condominio comparte la IP)
    for (let i = 0; i < 32; i++) {
        const attempt = await httpsCallable(nobody.functions, 'login')({ code: `ZZ${100 + i}` });
        if (/Demasiados intentos/.test(attempt.data.error || '')) { blocked = i; break; }
    }
    record('bloquea tras varios codigos invalidos', blocked !== null, `-> nunca bloqueo`);
    const lockedOut = await httpsCallable(nobody.functions, 'login')({ code: 'VF100' });
    equal('durante el bloqueo tampoco entra un codigo valido', lockedOut.data.success, false);

    console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
    if (failures.length) failures.forEach((f) => console.log(`  - ${f}`));
}

run().then(() => process.exit(failures.length ? 1 : 0)).catch((e) => { console.error('Error fatal:', e); process.exit(2); });
