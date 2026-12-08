// ======================================================
// PANTALLA DE BURSTING: PRESIÓN DE DISEÑO DE LA OP (RN)
// ======================================================
//
// Busca la OP en RN (dbo.OPsShared, base de producción de la empresa) y
// devuelve su presión de prueba de diseño (PresionPH). Es lo que hacía el
// evento Burs_BuscaValor del SCADA viejo, pero acá SOLO se muestra: el valor
// en el PLC (MW154) lo sigue escribiendo el HMI.
//
// Conexión directa a la instancia por defecto de RN con las variables RN_SQL_*.
// Solo hace un SELECT por OP (lee dbo.OPsShared y dbo.Disenos). Sin latido periódico: la conexión se abre cuando
// alguien busca y se cierra sola cuando queda sin uso.

const sql = require('mssql');
const { crearGestorPool } = require('../sql-pool');

function estaConfigurado() {
    return !!(process.env.RN_SQL_SERVER && process.env.RN_SQL_USER && process.env.RN_SQL_PASSWORD);
}

function configuracion() {
    return {
        server: process.env.RN_SQL_SERVER,
        database: process.env.RN_SQL_DATABASE || 'RN',
        user: process.env.RN_SQL_USER,
        password: process.env.RN_SQL_PASSWORD,
        connectionTimeout: 15000,
        requestTimeout: 15000,
        pool: { max: 2, min: 0, idleTimeoutMillis: 20000 },
        options: { encrypt: false, trustServerCertificate: true }
    };
}

const gestor = crearGestorPool({
    nombre: 'RN',
    estaConfigurado,
    configuracion,
    faltante: 'Faltan las variables RN_SQL_* para conectar a RN'
});

// PresionPH es texto. Las OP de fibra lo tienen como número en PSI
// ("2000.0000"); las de acero, con la unidad ("14.5 Mpa"). Si viniera otra
// cosa se devuelve tal cual, sin convertir. Vacío o cero = sin dato en RN.
function leerPresion(valor) {
    const texto = String(valor ?? '').trim();
    if (/^\d+(\.\d+)?$/.test(texto)) {
        const numero = Number(texto);
        return numero > 0 ? { psi: numero, texto: null } : { psi: null, texto: null };
    }
    return { psi: null, texto: texto || null };
}

// null si la OP no está en RN. En RN están todas las OP de la planta (fibra,
// acero, revestido...); Bursting solo ensaya fibra: caños y accesorios, o sea
// los diseños con TipoProducto = 'FIBRA'. De las otras no se devuelve presión.
async function buscarOp(op) {
    const pool = await gestor.obtenerPool();
    const r = await pool.request()
        .input('op', sql.BigInt, op)
        .query(`SELECT TOP 1 o.IDDiseno, o.Nombre, o.PresionPH, d.TipoProducto
                FROM dbo.OPsShared o
                LEFT JOIN dbo.Disenos d ON d.IDDiseno = o.IDDiseno
                WHERE o.Op = @op`);

    const fila = r.recordset[0];
    if (!fila) return null;

    const esFibra = (fila.TipoProducto || '').trim().toUpperCase() === 'FIBRA';

    return {
        diseno: fila.IDDiseno ? fila.IDDiseno.trim() : null,
        nombre: fila.Nombre ? fila.Nombre.trim() : null,
        esFibra,
        ...(esFibra ? leerPresion(fila.PresionPH) : { psi: null, texto: null })
    };
}

module.exports = { estaConfigurado, buscarOp };
