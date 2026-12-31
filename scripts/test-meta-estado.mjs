// Pruebas del WhatsApp oficial de Meta con plantillas (functions/src/rondas/meta-estado.js) con un fetch de mentira: nada sale
// a internet. Corre sin emuladores.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const M = require('../functions/src/rondas/meta-estado.js');

let passed = 0;
const failures = [];
function ok(name, condition, detail = '') {
    if (condition) { passed++; console.log(`  ok   ${name}`); } else { failures.push(name); console.log(`  FALLA ${name} ${detail}`); }
}
function equal(name, actual, expected) {
    ok(name, JSON.stringify(actual) === JSON.stringify(expected), `-> esperado ${JSON.stringify(expected)}, recibido ${JSON.stringify(actual)}`);
}

const config = { channel: 'meta', metaToken: 'TOKEN-SECRETO', metaPhoneId: '123456', metaTemplates: {
    mora: { name: 'aviso_mora', language: 'es', params: ['nombre', 'casa', 'saldo'], body: 'Hola {{1}}, casa {{2}}: debe {{3}}.' },
    general: { name: 'aviso_general', language: 'es', params: [], body: 'Aviso general de la administración.' }
} };

console.log('\nCanal y plantillas');
ok('solo es Meta con channel meta y sus claves', M.usesMeta(config) && !M.usesMeta({ ...config, channel: 'ultramsg' }) && !M.usesMeta({ channel: 'meta' }) && !M.usesMeta(null));
equal('la plantilla de mora (mensaje por morosidad)', M.templateFor(config, 'mora').name, 'aviso_mora');
equal('la de mensajes varios', M.templateFor(config, 'varios').name, 'aviso_general');
equal('sin plantilla configurada es null', M.templateFor({ ...config, metaTemplates: {} }, 'varios'), null);
equal('un nombre invalido no se acepta (solo minusculas, numeros y guion bajo)', M.normalizeTemplate({ name: 'Aviso Mora', params: [] }), null);
equal('un dato que no existe tampoco', M.normalizeTemplate({ name: 'aviso', params: ['nombre', 'telefono'] }), null);
equal('el idioma por defecto es es', M.normalizeTemplate({ name: 'aviso', params: ['nombre'] }).language, 'es');
equal('los datos se normalizan (mayusculas y espacios)', M.normalizeTemplate({ name: 'aviso', params: [' Nombre ', 'CASA'] }).params, ['nombre', 'casa']);

console.log('\nDatos de cada residente');
equal('los datos van en el orden de los huecos', M.templateParams(M.templateFor(config, 'mora'), { nombre: 'Ana', casa: 'A1', saldo: 'Q10.00', cuotas: 'Q9.00' }), ['Ana', 'A1', 'Q10.00']);
equal('un dato vacio o faltante pasa a un guion (Meta rechaza parametros vacios)', M.templateParams(M.templateFor(config, 'mora'), { nombre: '', casa: null }), ['-', '-', '-']);
equal('sin saltos de linea, tabuladores ni espacios repetidos (Meta los rechaza)', M.cleanParam('Ana\nPérez\t  López   Soto'), 'Ana Pérez López Soto');
equal('un dato muy largo se corta', M.cleanParam('x'.repeat(2000)).length, 1000);
equal('el texto que le llega al residente es el de la plantilla con sus datos', M.renderTemplate(M.templateFor(config, 'mora'), ['Ana', 'A1', 'Q10.00']), 'Hola Ana, casa A1: debe Q10.00.');
equal('cuenta los huecos de un texto', [M.bodyParamCount('Hola {{1}} y {{2}}'), M.bodyParamCount('sin huecos'), M.bodyParamCount('{{3}} {{1}}')], [2, 0, 3]);

console.log('\nEnviar con plantilla');
const calls = [];
const reply = (body, status = 200) => async (url, init) => { calls.push({ url: String(url), init }); return { ok: status < 400, status, json: async () => body }; };
const payload = M.buildTemplatePayload('50241001708', M.templateFor(config, 'mora'), ['Ana', 'A1', 'Q10.00']);
equal('el mensaje lleva la plantilla, el idioma y los datos', [payload.type, payload.template.name, payload.template.language.code, payload.template.components[0].type, payload.template.components[0].parameters.map((p) => p.text)], ['template', 'aviso_mora', 'es', 'body', ['Ana', 'A1', 'Q10.00']]);
equal('una plantilla sin huecos no lleva componentes', M.buildTemplatePayload('502', M.templateFor(config, 'varios'), []).template.components, []);
const sent = await M.sendTemplate(config, '50241001708', M.templateFor(config, 'mora'), ['Ana', 'A1', 'Q10.00'], reply({ messages: [{ id: 'wamid.ABC' }] }));
equal('Meta acepta: devuelve el id del mensaje', sent, { ok: true, id: 'wamid.ABC' });
ok('va a la API del numero con el token en la cabecera (no en la direccion)', calls[0].url === 'https://graph.facebook.com/v21.0/123456/messages' && calls[0].init.headers.Authorization === 'Bearer TOKEN-SECRETO' && !calls[0].url.includes('TOKEN'));
ok('y el cuerpo es el de la plantilla', JSON.parse(calls[0].init.body).template.name === 'aviso_mora');
const refused = await M.sendTemplate(config, '502', M.templateFor(config, 'mora'), ['a', 'b', 'c'], reply({ error: { code: 132001, message: 'Template name does not exist in the translation' } }, 404));
equal('Meta rechaza (plantilla no aprobada o no existe): devuelve el motivo y su codigo', [refused.ok, refused.code, /Template name/.test(refused.error)], [false, 132001, true]);
equal('sin respuesta de Meta no truena', (await M.sendTemplate(config, '502', M.templateFor(config, 'mora'), [], async () => { throw new Error('red caida'); })).ok, false);
ok('el resultado nunca trae el token', !JSON.stringify([sent, refused]).includes('TOKEN-SECRETO'));
equal('un texto libre tambien sale (solo llega a quien escribio en las ultimas 24 h)', (await M.sendText(config, '502', 'hola', reply({ messages: [{ id: 'wamid.X' }] }))).ok, true);

// ───────── El estado de cuenta en PDF (pedido del usuario el 2026-11-30) ─────────
console.log('\nEstado de cuenta en PDF: plantilla con el documento arriba');
{
    const withEstado = { ...config, metaTemplates: { ...config.metaTemplates, estado: M.DEFAULT_TEMPLATES.estado } };
    const tpl = M.templateFor(withEstado, 'estado');
    equal('la plantilla del estado de cuenta: estado_cuenta, con el documento arriba y sus 5 datos', [tpl.name, tpl.header, tpl.params], ['estado_cuenta', 'document', ['nombre', 'condominio', 'casa', 'fecha', 'saldo']]);
    equal('su texto tiene tantos huecos como datos', M.bodyParamCount(tpl.body), tpl.params.length);
    equal('una plantilla de estado SIN el documento arriba no sirve (Meta rechazaria el archivo)', M.templateFor({ ...config, metaTemplates: { estado: { ...M.DEFAULT_TEMPLATES.estado, header: undefined } } }, 'estado'), null);
    equal('sin la plantilla de estado es null (no cae a la de mora)', M.templateFor(config, 'estado'), null);
    equal('el dato fecha existe', M.VARIABLES.includes('fecha'), true);
    // El marbete general en PDF (2026-12-31): su propia plantilla con el documento arriba
    const mb = M.templateFor({ ...config, metaTemplates: { marbete: M.DEFAULT_TEMPLATES.marbete } }, 'marbete');
    equal('la plantilla del marbete general: marbete_sin_placas_de_vehiculos, con el documento arriba y sus 3 datos (nombre, condominio y lote)', [mb && mb.name, mb && mb.header, mb && mb.params, M.bodyParamCount(mb.body)], ['marbete_sin_placas_de_vehiculos', 'document', ['nombre', 'condominio', 'casa'], 3]);
    equal('sin el documento arriba no sirve, y sin ella es null (no cae a la del estado de cuenta)', [M.templateFor({ ...config, metaTemplates: { marbete: { ...M.DEFAULT_TEMPLATES.marbete, header: undefined } } }, 'marbete'), M.templateFor({ ...config, metaTemplates: { estado: M.DEFAULT_TEMPLATES.estado } }, 'marbete')], [null, null]);
    equal('el nombre del archivo: sin barras ni caracteres raros y con .pdf', [M.cleanFileName('Estado de cuenta A/01: Núñez'), M.cleanFileName(''), M.cleanFileName('x.PDF')], ['Estado de cuenta A 01 Núñez.pdf', 'documento.pdf', 'x.PDF']);
    const p = M.buildTemplatePayload('502', tpl, ['Ana', 'La Perla', 'A1', '30/11/2026', 'Q10.00'], { id: 'MEDIA-1', filename: 'Estado.pdf' });
    equal('el mensaje lleva primero el documento (id subido y nombre) y despues los datos', [p.template.components[0].type, p.template.components[0].parameters[0].type, p.template.components[0].parameters[0].document, p.template.components[1].type], ['header', 'document', { id: 'MEDIA-1', filename: 'Estado.pdf' }, 'body']);
    calls.length = 0;
    const steps = [{ id: 'MEDIA-77' }, { messages: [{ id: 'wamid.PDF' }] }];
    const seq = async (url, init) => { calls.push({ url: String(url), init }); return { ok: true, status: 200, json: async () => steps.shift() }; };
    const pdf = Buffer.from('%PDF-1.4 prueba');
    const out = await M.sendTemplateWithDocument(config, '50241001708', tpl, ['Ana', 'La Perla', 'A1', '30/11/2026', 'Q10.00'], { buffer: pdf, fileName: 'Estado de cuenta A1.pdf' }, seq);
    equal('primero sube el PDF a Meta y despues manda la plantilla con el', [out, calls.map((c) => c.url)], [{ ok: true, id: 'wamid.PDF' }, ['https://graph.facebook.com/v21.0/123456/media', 'https://graph.facebook.com/v21.0/123456/messages']]);
    const form = calls[0].init.body;
    ok('la subida es un formulario con el archivo (tipo PDF, su nombre) y el token en la cabecera', form instanceof FormData && form.get('messaging_product') === 'whatsapp' && form.get('type') === 'application/pdf' && form.get('file').name === 'Estado de cuenta A1.pdf' && calls[0].init.headers.Authorization === 'Bearer TOKEN-SECRETO');
    ok('el archivo que sube es el PDF tal cual', Buffer.from(await form.get('file').arrayBuffer()).equals(pdf));
    equal('la plantilla lleva el id que dio Meta', JSON.parse(calls[1].init.body).template.components[0].parameters[0].document, { id: 'MEDIA-77', filename: 'Estado de cuenta A1.pdf' });
    calls.length = 0;
    const badUp = await M.sendTemplateWithDocument(config, '502', tpl, [], { buffer: pdf, fileName: 'x.pdf' }, reply({ error: { code: 131053, message: 'Media upload error' } }, 400));
    equal('si Meta no acepta el archivo no se manda la plantilla y dice por que', [badUp.ok, badUp.code, /subir el archivo/.test(badUp.error), calls.length], [false, 131053, true, 1]);
    equal('sin respuesta al subir no truena', (await M.uploadMedia(config, { buffer: pdf, fileName: 'x.pdf' }, async () => { throw new Error('red caida'); })).ok, false);

    // El PDF de ejemplo que pide Meta al crear la plantilla (set-whatsapp-plantillas.mjs --crear-estado): hecho a mano, sin librerias
    const { samplePdf, SAMPLE_LINES } = await import('./lib-pdf-ejemplo.mjs');
    const sample = samplePdf();
    const text = sample.toString('latin1');
    ok('el PDF de ejemplo empieza y termina como un PDF', text.startsWith('%PDF-1.4\n') && text.endsWith('%%EOF\n'));
    const xrefAt = Number(text.match(/startxref\n(\d+)\n/)[1]);
    ok('su tabla xref esta donde dice startxref', text.slice(xrefAt, xrefAt + 5) === 'xref\n');
    const offsets = [...text.slice(xrefAt).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    ok('cada objeto esta donde dice la tabla (5 objetos)', offsets.length === 5 && offsets.every((at, i) => text.slice(at).startsWith(`${i + 1} 0 obj\n`)));
    const length = Number(text.match(/<< \/Length (\d+) >>\nstream\n/)[1]);
    const streamAt = text.indexOf('stream\n') + 7;
    ok('el largo del contenido es el que dice el PDF', text.slice(streamAt + length, streamAt + length + 11) === '\nendstream\n');
    ok('lleva solo datos inventados (Residencial Ejemplo, Ana Lopez) y nada fuera de ASCII', SAMPLE_LINES.some((l) => l.includes('Residencial Ejemplo')) && /^[\x0a\x20-\x7e]*$/.test(text));
}

console.log('\nConexion del numero');
equal('CONNECTED = conectado, con la calidad del numero (sin nivel de limite: limite desconocido)', await M.connection(config, reply({ status: 'CONNECTED', quality_rating: 'GREEN', verified_name: 'Residenciales La Perla', display_phone_number: '+502 1111 2222' })), { connected: true, state: 'connected', provider: 'meta', quality: 'GREEN', name: 'Residenciales La Perla', number: '+502 1111 2222', tier: '', limit: null });
// El limite de mensajes (pedido del 2026-11-30: personas distintas en 24 horas; 250 sin verificar el negocio, 2,000 verificado)
equal('el nivel de limite del numero llega como numero (TIER_250 = 250, TIER_2K = 2000)', [(await M.connection(config, reply({ status: 'CONNECTED', messaging_limit_tier: 'TIER_250' }))).limit, (await M.connection(config, reply({ status: 'CONNECTED', messaging_limit_tier: 'TIER_2K' }))).limit, (await M.connection(config, reply({ status: 'CONNECTED', messaging_limit_tier: 'TIER_2K' }))).tier], [250, 2000, 'TIER_2K']);
ok('y se lo pide a Meta', /messaging_limit_tier/.test(readFileSync(new URL('../functions/src/rondas/meta-estado.js', import.meta.url), 'utf8')));
equal('FLAGGED (calidad baja) todavia puede enviar', (await M.connection(config, reply({ status: 'FLAGGED' }))).connected, true);
for (const status of ['RESTRICTED', 'DISCONNECTED', 'PENDING']) equal(`${status} = no se puede enviar`, (await M.connection(config, reply({ status }))).connected, false);
equal('un token vencido (codigo 190) se dice', await M.connection(config, reply({ error: { code: 190, message: 'Error validating access token' } }, 401)), { connected: false, state: 'token-invalido', provider: 'meta' });
equal('si Meta no responde no se sabe (null): se deja seguir', (await M.connection(config, async () => { throw new Error('red caida'); })).connected, null);
equal('sin claves de Meta no se sabe', (await M.connection({ channel: 'ultramsg' })).connected, null);
ok('el texto del estado empieza como siempre (la pantalla ofrece enviarlo a mano)', M.describeConnection({ state: 'restricted' }).startsWith('WhatsApp no está conectado') && /token de acceso/.test(M.describeConnection({ state: 'token-invalido' })));

// ───────── Imagenes y archivos del chat (pedido del usuario el 2026-12-03) ─────────
console.log('\nChat: mandar una imagen o un archivo, y bajar el que manda el residente');
{
    const calls = [];
    const steps = [{ id: 'MEDIA-IMG' }, { messages: [{ id: 'wamid.IMG' }] }];
    const seq = async (url, init) => { calls.push({ url: String(url), init }); return { ok: true, status: 200, json: async () => steps.shift() }; };
    const png = Buffer.from('89504e470d0a1a0a0000', 'hex');
    const out = await M.sendMedia(config, '50241001708', { buffer: png, fileName: 'foto.png', mime: 'image/png', kind: 'image' }, 'Esta es la boleta', seq);
    equal('una imagen: primero se sube y despues se manda con su pie (caption); devuelve el id del archivo', [out, calls.map((c) => c.url)], [{ ok: true, id: 'wamid.IMG', mediaId: 'MEDIA-IMG' }, ['https://graph.facebook.com/v21.0/123456/media', 'https://graph.facebook.com/v21.0/123456/messages']]);
    equal('el mensaje es de tipo imagen, con el id que dio Meta y el texto', (({ type, image }) => ({ type, image }))(JSON.parse(calls[1].init.body)), { type: 'image', image: { id: 'MEDIA-IMG', caption: 'Esta es la boleta' } });
    ok('la subida lleva el tipo de la imagen y su nombre tal cual (no lo vuelve .pdf)', calls[0].init.body.get('type') === 'image/png' && calls[0].init.body.get('file').name === 'foto.png');
    calls.length = 0;
    steps.push({ id: 'MEDIA-DOC' }, { messages: [{ id: 'wamid.DOC' }] });
    await M.sendMedia(config, '502', { buffer: Buffer.from('PK\u0003\u0004 hoja'), fileName: 'Cuotas 2026.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', kind: 'document' }, '', seq);
    equal('un documento va con su nombre y sin pie si no se escribio nada', JSON.parse(calls[1].init.body).document, { id: 'MEDIA-DOC', filename: 'Cuotas 2026.xlsx' });
    calls.length = 0;
    const bad = await M.sendMedia(config, '502', { buffer: png, fileName: 'x.png', mime: 'image/png', kind: 'image' }, '', reply({ error: { code: 131053, message: 'Media upload error' } }, 400));
    equal('si Meta no acepta el archivo, no se manda el mensaje', [bad.ok, bad.code], [false, 131053]);
    equal('el nombre de un archivo del chat conserva su extension y quita lo raro', [M.cleanAnyFileName('a/b:c.docx'), M.cleanAnyFileName('')], ['a b c.docx', 'archivo']);

    // Bajar: dos pasos (el enlace y despues el archivo, los dos con la clave)
    const got = [];
    const two = async (url, init) => {
        got.push({ url: String(url), auth: init && init.headers && init.headers.Authorization });
        if (String(url).includes('graph.facebook.com')) return { ok: true, status: 200, json: async () => ({ url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1', mime_type: 'image/jpeg', file_size: 4 }) };
        return { ok: true, status: 200, headers: { get: () => 'image/jpeg' }, arrayBuffer: async () => Uint8Array.from([0xff, 0xd8, 0xff, 0x00]).buffer };
    };
    const down = await M.downloadMedia(config, 'MEDIA-77', 1024, two);
    equal('bajar: pide el enlace y despues el archivo, siempre con la clave', [down.ok, down.mime, down.size, got.map((g) => g.url.split('?')[0]), got.every((g) => g.auth === 'Bearer TOKEN-SECRETO')], [true, 'image/jpeg', 4, ['https://graph.facebook.com/v21.0/MEDIA-77', 'https://lookaside.fbsbx.com/whatsapp_business/attachments/'], true]);
    equal('un archivo mas grande de lo que se acepta no se baja', (await M.downloadMedia(config, 'MEDIA-77', 2, two)).ok, false);
    equal('un id raro no se pide', (await M.downloadMedia(config, '../me', 1024, two)).ok, false);
    equal('si Meta ya no lo tiene, lo dice', (await M.downloadMedia(config, 'MEDIA-9', 1024, reply({ error: { code: 100, message: 'Unsupported get request' } }, 400))).ok, false);
    equal('un enlace que no es https no se sigue', (await M.downloadMedia(config, 'MEDIA-9', 1024, reply({ url: 'http://x' }))).ok, false);
}

console.log(`\nResultado: ${passed} correctas, ${failures.length} fallas`);
if (failures.length) failures.forEach((f) => console.log(`  - ${f}`));
process.exit(failures.length ? 1 : 0);
