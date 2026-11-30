// ======================================================
// VISOR DE FLUJO DISPERSO: CONSULTAS
// ======================================================
//
// Los reportes de inspección electromagnética los manda a SQL Server el
// programa NDT-Inspección (uno por caño, al terminar de pasar) a la tabla
// dbo.NDT_ReporteCano. Acá solo se LEEN, con la misma cuenta de solo lectura
// del Visor PH (ver ../ph/sql.js): esa cuenta tiene que poder hacer SELECT
// sobre la tabla.
//
// El nombre de la tabla se puede cambiar con NDT_SQL_TABLA. Va pegado en el
// SQL (no se puede pasar como parámetro), por eso se valida: solo letras,
// números, _ y un esquema opcional (dbo.Tabla o [dbo].[Tabla]).
//
// Las fechas se devuelven como texto 'YYYY-MM-DD HH:MM:SS' armado por el
// propio SQL Server, para que ninguna conversión de zona horaria las corra.
//
// Mm = milímetros desde la punta del caño. La traza es [[mm, señal], ...].

const { sql, obtenerPool } = require('../ph/sql');

const TABLA_POR_OMISION = 'dbo.NDT_ReporteCano';
const FORMATO_TABLA = /^(\[?\w+\]?\.)?\[?\w+\]?$/;

function tablaConfigurada() {

    const pedida = (process.env.NDT_SQL_TABLA || '').trim();

    if (!pedida) return TABLA_POR_OMISION;

    if (!FORMATO_TABLA.test(pedida)) {
        console.warn(`Visor de flujo disperso: NDT_SQL_TABLA tiene un nombre no válido (${pedida}); se usa ${TABLA_POR_OMISION}.`);
        return TABLA_POR_OMISION;
    }

    return pedida;
}

const TABLA = tablaConfigurada();

const FECHA = col => `CONVERT(varchar(19), ${col}, 120)`;

// OP es nvarchar(50) y caño nvarchar(30) en la tabla.
const textoOp = valor => [sql.NVarChar(50), valor];
const textoCano = valor => [sql.NVarChar(30), valor];

// Los campos de texto que no se cargaron quedan en null.
const texto = v => (v === null || v === undefined || String(v).trim() === '') ? null : String(v).trim();
const numero = v => (v === null || v === undefined) ? null : Number(v);

// Las columnas JSON las arma el programa NDT: si alguna llegara cortada o
// dañada, ese reporte se muestra igual (sin ese dato) en vez de fallar.
function leerJson(valor, porOmision) {
    if (!valor) return porOmision;
    try {
        const datos = JSON.parse(valor);
        return Array.isArray(datos) ? datos : porOmision;
    } catch {
        return porOmision;
    }
}

async function listarOps() {

    const pool = await obtenerPool();

    const r = await pool.request().query(`
        SELECT TOP 300 OrdenProduccion AS op, COUNT(DISTINCT Cano) AS canos, ${FECHA('MAX(FechaHora)')} AS ultimo
        FROM ${TABLA}
        WHERE OrdenProduccion IS NOT NULL AND OrdenProduccion <> ''
        GROUP BY OrdenProduccion
        ORDER BY MAX(FechaHora) DESC`);

    return r.recordset;
}

// Los de calibración ("35 Cal") van al final, después de los caños en orden numérico.
async function listarCanos(op) {

    const pool = await obtenerPool();

    const r = await pool.request()
        .input('op', ...textoOp(op))
        .query(`
            SELECT Cano AS cano,
                   MAX(CAST(Calibracion AS int)) AS calibracion,
                   MAX(Clase) AS clase,
                   COUNT(*) AS pasadas,
                   ${FECHA('MAX(FechaHora)')} AS ultimo
            FROM ${TABLA}
            WHERE OrdenProduccion = @op
            GROUP BY Cano
            ORDER BY CASE WHEN TRY_CAST(Cano AS int) IS NULL THEN 1 ELSE 0 END, TRY_CAST(Cano AS int), Cano`);

    return r.recordset.map(c => ({ ...c, calibracion: !!c.calibracion }));
}

// Un mismo caño puede haberse pasado más de una vez.
async function listarReportes(op, cano) {

    const pool = await obtenerPool();

    const r = await pool.request()
        .input('op', ...textoOp(op))
        .input('cano', ...textoCano(cano))
        .query(`
            SELECT Id AS id, ${FECHA('FechaHora')} AS fecha, Clase AS clase,
                   FallasCriticas AS criticas, FallasMenores AS menores
            FROM ${TABLA}
            WHERE OrdenProduccion = @op AND Cano = @cano
            ORDER BY FechaHora DESC, Id DESC`);

    return r.recordset;
}

async function obtenerReporte(id) {

    const pool = await obtenerPool();

    const r = await pool.request()
        .input('id', sql.BigInt, id)
        .query(`
            SELECT Id AS id, ${FECHA('FechaHora')} AS fecha, Equipo AS equipo,
                   OrdenProduccion AS op, Cano AS cano, Calibracion AS calibracion,
                   LargoMm AS largoMm, LargoPies AS largoPies, Clase AS clase,
                   FallasCriticas AS criticas, FallasMenores AS menores,
                   AmplitudMaxima AS amplitudMaxima,
                   UmbralCritico AS umbralCritico, UmbralMenor AS umbralMenor,
                   MascaraEntradaMm AS mascaraEntradaMm, MascaraSalidaMm AS mascaraSalidaMm,
                   ClienteDiseno AS clienteDiseno, Lote AS lote, Especificacion AS especificacion,
                   Operador AS operador, Locacion AS locacion,
                   Diametro AS diametro, Pared AS pared, Grado AS grado,
                   Peso AS peso, Conexiones AS conexiones, Rango AS rango,
                   FallasJson AS fallasJson, TrazaJson AS trazaJson
            FROM ${TABLA}
            WHERE Id = @id`);

    const f = r.recordset[0];

    if (!f) return null;

    const fallas = leerJson(f.fallasJson, [])
        .map(x => ({ mm: Number(x.mm), amplitud: Number(x.amplitud), nivel: x.nivel === 'critica' ? 'critica' : 'menor' }))
        .filter(x => Number.isFinite(x.mm) && Number.isFinite(x.amplitud))
        .sort((a, b) => a.mm - b.mm);

    const traza = leerJson(f.trazaJson, [])
        .map(p => [Number(p[0]), Number(p[1])])
        .filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]));

    return {
        id: Number(f.id),
        fecha: f.fecha,
        equipo: texto(f.equipo),
        op: texto(f.op),
        cano: String(f.cano),
        calibracion: !!f.calibracion,
        largoMm: numero(f.largoMm),
        largoPies: numero(f.largoPies),
        clase: Number(f.clase),
        criticas: Number(f.criticas),
        menores: Number(f.menores),
        amplitudMaxima: numero(f.amplitudMaxima),
        umbralCritico: Number(f.umbralCritico),
        umbralMenor: Number(f.umbralMenor),
        mascaraEntradaMm: Number(f.mascaraEntradaMm),
        mascaraSalidaMm: Number(f.mascaraSalidaMm),
        orden: {
            clienteDiseno: texto(f.clienteDiseno),
            lote: texto(f.lote),
            especificacion: texto(f.especificacion),
            operador: texto(f.operador),
            locacion: texto(f.locacion)
        },
        tuberia: {
            diametro: texto(f.diametro),
            pared: texto(f.pared),
            grado: texto(f.grado),
            peso: texto(f.peso),
            conexiones: texto(f.conexiones),
            rango: texto(f.rango)
        },
        fallas,
        traza
    };
}

module.exports = { TABLA, listarOps, listarCanos, listarReportes, obtenerReporte };
