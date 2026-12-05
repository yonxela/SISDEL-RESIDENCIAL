// Facturacion electronica FEL (SAT Guatemala) con el certificador Digifact (API NUC v2).
// Este archivo no importa firebase ni llama a internet: arma y valida los documentos (se prueba con scripts/test-fel.mjs).
// Tipos de documento: FACT (factura con IVA incluido, regimen general), RECI (recibo, sin IVA) y RDON (recibo por donacion,
// sin IVA; exige el tipo de personeria del emisor). Las frases de cada tipo las define el emisor (configuracion).
// El RECI tambien lleva el tipo de personeria SI el emisor lo tiene (2026-12-04), como los Recibos que certifica la propia SAT
// en su Agencia Virtual (TipoPersoneria="719" con AfiliacionIVA="EXE"). El catalogo oficial de mensajes de la SAT
// (github.com/notificacioneselectfel/Catalogo-FEL, FEL_RCP423) dice que el RDON y el RECI no exigen afiliacion al IVA cuando el
// tipo de personeria es uno de su lista (719 entre ellos); FEL_RCP422 y FEL_RCP460 dejan emitir el RECI por personeria.

const DOC_TYPES = {
    FACT: { label: 'Factura', taxes: true },
    RECI: { label: 'Recibo', taxes: false, personeria: 'optional' },
    RDON: { label: 'Recibo por donación', taxes: false, personeria: true }
};
const ENVS = ['test', 'prod'];
// 'SIN' no es un valor de la SAT: es la marca de SISDEL para un emisor que NO esta afiliado al IVA y emite recibos por su tipo
// de personeria (FEL_RCP423 del catalogo oficial: "la casilla AfiliacionIVA se encuentra vacia"). El documento lleva la casilla vacia.
const NO_IVA = 'SIN';
const AFFILIATIONS = ['GEN', 'EXE', 'PEQ', NO_IVA];
const IVA_RATE = 0.12;
// La SAT no admite consumidor final desde este monto: el documento debe llevar NIT o DPI
const CF_LIMIT = 2500;
const MAX_ITEMS = 50;
const MAX_TOTAL = 10000000;

function baseUrl(env) {
    return env === 'prod' ? 'https://nucgt.digifact.com/gt.com.apinuc/api' : 'https://testnucgt.digifact.com/api';
}

// NIT a 12 digitos con ceros adelante (asi lo pide Digifact en TAXID y en el usuario)
function pad12(nit) {
    return cleanNit(nit).padStart(12, '0').slice(-12);
}
// Solo digitos y la K final
function cleanNit(nit) {
    return String(nit || '').toUpperCase().replace(/[^0-9K]/g, '');
}
// Digito verificador del NIT (modulo 11; el 10 se escribe K)
function validNit(nit) {
    const s = cleanNit(nit);
    if (!/^\d{1,11}[\dK]$/.test(s)) return false;
    const body = s.slice(0, -1);
    let sum = 0;
    for (let i = 0; i < body.length; i++) sum += Number(body[i]) * (body.length + 1 - i);
    const mod = (11 - (sum % 11)) % 11;
    return s.slice(-1) === (mod === 10 ? 'K' : String(mod));
}
const cleanCui = (cui) => String(cui || '').replace(/\D/g, '');
const validCui = (cui) => /^\d{13}$/.test(cleanCui(cui));

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const text = (value, max) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);

// ── Numero a letras, para la adenda CANTIDAD_LETRAS ──
const UNITS = ['', 'UNO', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE', 'DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE',
    'QUINCE', 'DIECISEIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE', 'VEINTE', 'VEINTIUNO', 'VEINTIDOS', 'VEINTITRES', 'VEINTICUATRO',
    'VEINTICINCO', 'VEINTISEIS', 'VEINTISIETE', 'VEINTIOCHO', 'VEINTINUEVE'];
const TENS = ['', '', '', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA'];
const HUNDREDS = ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS'];

function wordsBelowThousand(n) {
    if (n === 100) return 'CIEN';
    const parts = [];
    if (n >= 100) { parts.push(HUNDREDS[Math.floor(n / 100)]); n %= 100; }
    if (n >= 30) { parts.push(TENS[Math.floor(n / 10)] + (n % 10 ? ' Y ' + UNITS[n % 10] : '')); } else if (n > 0) parts.push(UNITS[n]);
    return parts.join(' ');
}
// "UNO" pasa a "UN" delante de MIL, MILLONES o el nombre de la moneda (veintiun mil, un quetzal)
const short = (words) => words.replace(/VEINTIUNO$/, 'VEINTIUN').replace(/UNO$/, 'UN');
function integerWords(n) {
    if (n === 0) return 'CERO';
    const millions = Math.floor(n / 1000000);
    const thousands = Math.floor((n % 1000000) / 1000);
    const rest = n % 1000;
    const parts = [];
    if (millions) parts.push(millions === 1 ? 'UN MILLON' : short(integerWords(millions)) + ' MILLONES');
    if (thousands) parts.push(thousands === 1 ? 'MIL' : short(wordsBelowThousand(thousands)) + ' MIL');
    if (rest) parts.push(wordsBelowThousand(rest));
    return parts.join(' ');
}
function amountInWords(amount, currency = 'GTQ') {
    const cents = Math.round(round2(amount) * 100);
    const whole = Math.floor(cents / 100);
    const noun = currency === 'GTQ' ? (whole === 1 ? 'QUETZAL' : 'QUETZALES') : currency;
    return `${short(integerWords(whole))} ${noun} CON ${String(cents % 100).padStart(2, '0')}/100`;
}

// Hora local de Guatemala (UTC-6, sin horario de verano) como la pide el DTE: 2026-12-01T16:30:00-06:00
function guatemalaDateTime(ms) {
    return new Date(ms - 6 * 3600 * 1000).toISOString().replace(/\.\d+Z$/, '-06:00');
}

class FelError extends Error {
    constructor(message, userCode = 'invalid-argument') { super(message); this.userCode = userCode; }
}
const fail = (message, code) => { throw new FelError(message, code); };

// ── Lo que llega del navegador: se limpia y se valida antes de armar nada ──
function normalizeItems(items) {
    if (!Array.isArray(items) || items.length === 0) fail('Agregue al menos una línea con su descripción y su monto.');
    if (items.length > MAX_ITEMS) fail(`Un documento admite hasta ${MAX_ITEMS} líneas.`);
    return items.map((raw, index) => {
        const description = text(raw && raw.description, 500);
        const qty = Number(raw && raw.qty != null && raw.qty !== '' ? raw.qty : 1);
        const price = Number(raw && raw.price);
        if (!description) fail(`Línea ${index + 1}: falta la descripción.`);
        if (!(qty > 0) || !Number.isFinite(qty)) fail(`Línea ${index + 1}: la cantidad debe ser mayor que cero.`);
        if (!(price > 0) || !Number.isFinite(price)) fail(`Línea ${index + 1}: el precio debe ser mayor que cero.`);
        return { description, qty: Math.round(qty * 10000) / 10000, price: round2(price), type: raw && raw.type === 'Bien' ? 'Bien' : 'Servicio' };
    });
}
const itemTotal = (item) => round2(item.qty * item.price);
const grandTotal = (items) => round2(items.reduce((sum, item) => sum + itemTotal(item), 0));

// Receptor: NIT (con digito verificador), DPI/CUI (13 cifras) o consumidor final
function normalizeBuyer(buyer, total) {
    const kind = buyer && ['NIT', 'CUI', 'CF'].includes(buyer.kind) ? buyer.kind : 'CF';
    const address = text(buyer && buyer.address, 200) || 'CIUDAD';
    if (kind === 'CF') {
        if (total >= CF_LIMIT) fail(`Desde Q${CF_LIMIT.toFixed(2)} la SAT no admite consumidor final: escriba el NIT o el DPI del receptor.`);
        return { kind, taxId: 'CF', name: text(buyer && buyer.name, 200) || 'CONSUMIDOR FINAL', address };
    }
    const name = text(buyer && buyer.name, 200);
    if (!name) fail('Falta el nombre del receptor.');
    if (kind === 'NIT') {
        if (!validNit(buyer.taxId)) fail('El NIT del receptor no es válido: revise los números y el dígito verificador.');
        return { kind, taxId: cleanNit(buyer.taxId), name, address };
    }
    if (!validCui(buyer.taxId)) fail('El DPI del receptor debe tener 13 números.');
    return { kind, taxId: cleanCui(buyer.taxId), name, address };
}

// Frases del emisor para un tipo de documento: [{ tipo, escenario }] (catalogo de la SAT)
function normalizePhrases(list) {
    return (Array.isArray(list) ? list : [])
        .map((p) => ({ tipo: Math.trunc(Number(p && p.tipo)), escenario: Math.trunc(Number(p && p.escenario)) }))
        .filter((p) => p.tipo >= 1 && p.tipo <= 9 && p.escenario >= 1 && p.escenario <= 99)
        .slice(0, 6);
}

// ── El documento (JSON del NUC) ──
// emitter: configuracion del emisor; input: { docType, items, buyer, observaciones }; opts: { reference, issuedAt }
function buildDte(emitter, input, opts) {
    const docType = input.docType;
    const kind = DOC_TYPES[docType];
    if (!kind) fail('Tipo de documento no admitido.');
    const docConfig = (emitter.docs || {})[docType] || {};
    const phrases = normalizePhrases(docConfig.frases);
    if (!phrases.length) fail(`El emisor no tiene frases configuradas para ${kind.label}.`, 'failed-precondition');
    // RDON lo exige; RECI lo lleva si el emisor lo tiene (personeria: 'optional'); FACT nunca
    const personeria = /^\d{3,4}$/.test(String(emitter.tipoPersoneria || '')) ? String(emitter.tipoPersoneria) : '';
    if (kind.personeria === true && !personeria) {
        fail('Para el recibo por donación falta el tipo de personería del emisor.', 'failed-precondition');
    }
    // Sin afiliacion al IVA solo se emiten recibos, y por el tipo de personeria
    const noIva = emitter.afiliacionIVA === NO_IVA;
    if (noIva && kind.taxes) fail('Un emisor sin afiliación al IVA no emite facturas: solo recibos.', 'failed-precondition');
    if (noIva && !personeria) fail('Un emisor sin afiliación al IVA necesita su tipo de personería para emitir recibos.', 'failed-precondition');
    const items = normalizeItems(input.items);
    const total = grandTotal(items);
    if (total > MAX_TOTAL) fail('El total del documento es demasiado alto.');
    const buyer = normalizeBuyer(input.buyer, total);
    const branch = emitter.branch || {};

    let totalTax = 0;
    const lines = items.map((item, index) => {
        const lineTotal = itemTotal(item);
        const line = {
            Number: String(index + 1), Codes: null, Type: item.type, Description: item.description,
            Qty: item.qty.toFixed(6), UnitOfMeasure: item.type === 'Bien' ? 'UNI' : 'SER', Price: item.price.toFixed(6), Discounts: null,
            Taxes: null, Totals: { TotalItem: lineTotal.toFixed(6) }
        };
        if (kind.taxes) {
            // El precio lleva el IVA incluido: base = total / 1.12
            const taxable = lineTotal / (1 + IVA_RATE);
            const tax = lineTotal - taxable;
            totalTax += tax;
            line.Taxes = { Tax: [{ Code: '1', Description: 'IVA', TaxableAmount: taxable.toFixed(6), Amount: tax.toFixed(6) }] };
        }
        return line;
    });

    const header = { DocType: docType, IssuedDateTime: opts.issuedAt, Currency: 'GTQ' };
    if (kind.personeria && personeria) header.AdditionalIssueDocInfo = [{ Name: 'TipoPersoneria', Data: null, Value: personeria }];

    const buyerNode = { TaxID: buyer.taxId, Name: buyer.name, AddressInfo: { Address: buyer.address, City: '01010', District: 'GUATEMALA', State: 'GUATEMALA', Country: 'GT' } };
    if (buyer.kind === 'CUI') buyerNode.TaxIDType = 'CUI';

    const totals = { GrandTotal: { InvoiceTotal: total.toFixed(6) } };
    if (kind.taxes) totals.TotalTaxes = { TotalTax: [{ Description: 'IVA', Amount: totalTax.toFixed(6) }] };

    const dte = {
        Version: '1.00', CountryCode: 'GT',
        Header: header,
        Seller: {
            TaxID: pad12(emitter.taxId).replace(/^0+/, ''),
            TaxIDAdditionalInfo: [{ Name: 'AfiliacionIVA', Data: null, Value: noIva ? '' : (AFFILIATIONS.includes(emitter.afiliacionIVA) ? emitter.afiliacionIVA : 'GEN') }],
            Name: text(emitter.sellerName, 200) || 'EMISOR',
            // Cada frase es un par TipoFrase / Escenario unido por el mismo numero en Data
            AdditionlInfo: phrases.flatMap((p, i) => [
                { Name: 'TipoFrase', Data: String(i + 1), Value: String(p.tipo) },
                { Name: 'Escenario', Data: String(i + 1), Value: String(p.escenario) }
            ]),
            BranchInfo: {
                Code: String(branch.code || '1'), Name: text(branch.name, 200) || text(emitter.sellerName, 200) || 'PRINCIPAL',
                AddressInfo: {
                    Address: text(branch.address, 200) || 'CIUDAD', City: text(branch.postalCode, 10) || '01001',
                    District: text(branch.municipio, 80) || 'Guatemala', State: text(branch.departamento, 80) || 'Guatemala', Country: 'GT'
                }
            }
        },
        Buyer: buyerNode,
        ThirdParties: null,
        Items: lines,
        Totals: totals,
        AdditionalDocumentInfo: {
            AdditionalInfo: [{
                Code: opts.reference, Type: 'ADENDA',
                AditionalData: { Data: [{
                    Info: [
                        { Name: 'OBSERVACIONES', Data: null, Value: text(input.observaciones, 500) || '-' },
                        { Name: 'CANTIDAD_LETRAS', Data: null, Value: amountInWords(total) }
                    ], Name: 'INFORMACION_ADICIONAL'
                }] },
                AditionalInfo: [{ Name: 'VALIDAR_REFERENCIA_INTERNA', Data: null, Value: 'NO_VALIDAR' }]
            }]
        }
    };
    return { dte, items, buyer, total, tax: kind.taxes ? round2(totalTax) : 0 };
}

// Digifact responde code 1 al certificar (su manual dice 0): vale cualquiera de los dos si viene el numero de autorizacion
function certified(result) {
    return !!result && (Number(result.code) === 0 || Number(result.code) === 1) && !!result.authNumber;
}
// Respuesta de CancelFelGT: Codigo 1 (o 0 con acuse de la SAT)
function canceled(result) {
    if (!result) return false;
    const code = Number(result.Codigo != null ? result.Codigo : result.code);
    const ack = result.AcuseReciboSAT || result.acuseReciboSAT;
    return code === 1 || (code === 0 && !!ack);
}
const providerMessage = (result, fallback) => text([result && (result.message || result.Mensaje), result && result.description].filter(Boolean).join(': '), 600) || fallback;

module.exports = {
    DOC_TYPES, ENVS, AFFILIATIONS, NO_IVA, CF_LIMIT, MAX_ITEMS, FelError, fail,
    baseUrl, pad12, cleanNit, validNit, cleanCui, validCui, round2, text, amountInWords, guatemalaDateTime,
    normalizeItems, normalizeBuyer, normalizePhrases, grandTotal, buildDte, certified, canceled, providerMessage
};
