// ======================================================
// VISOR DE FLUJO DISPERSO: RUTAS
// ======================================================
//
// Muestra los reportes de inspección electromagnética de cada caño (los manda
// el programa NDT-Inspección a SQL Server) y genera el PDF de cada uno.
//
// Se monta desde server.js con:
//   require('./flujo/rutas')(app, { requierePermiso, requierePermisoPagina });
//
// Usa el permiso 'visor', el mismo de los otros visores de ensayos. Las
// librerías del gráfico las sirve el Visor PH (/ph-assets/): mismo permiso y
// mismas versiones, así no se copian dos veces.

const path = require('path');
const consultas = require('./consultas');
const lote = require('./lote');
const { generarPdfReporte, nombreArchivoPdf } = require('./pdf');
const { estaConfigurado, esErrorDeConexion } = require('../ph/sql');

// OP es nvarchar(50) y caño nvarchar(30) en la tabla.
function textoValido(valor, maximo) {
    const v = typeof valor === 'string' ? valor.trim() : '';
    return v.length > 0 && v.length <= maximo ? v : null;
}

// Filtros de la descarga masiva. Devuelve { filtros } o { error }.
//   op, desde, hasta (YYYY-MM-DD), clases ([1, 2, 3]), calibracion (true/false)
function leerFiltrosLote(body) {

    const b = body || {};
    const vacio = v => v === undefined || v === null || v === '';

    // Una fecha mal escrita se avisa (no se ignora en silencio: se descargaría
    // algo distinto de lo que se pidió). Se comprueba que el día exista.
    const fecha = v => {
        if (vacio(v)) return { valor: null };
        if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
            const d = new Date(`${v}T00:00:00Z`);
            // "2026-13-01" no es una fecha (Date da inválida); "2026-02-30" se corre a marzo y no coincide
            if (!Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v) return { valor: v };
        }
        return { error: true };
    };

    const desde = fecha(b.desde);
    const hasta = fecha(b.hasta);
    if (desde.error || hasta.error) return { error: 'Fecha inválida' };

    // Lo mismo con la OP: una demasiado larga no se ignora (se bajaría otra cosa).
    const opPedida = typeof b.op === 'string' ? b.op.trim() : b.op;
    const op = vacio(opPedida) ? null : textoValido(opPedida, 50);
    if (!vacio(opPedida) && !op) return { error: 'OP inválida' };

    let clases = [];
    if (!vacio(b.clases)) {
        const clase = c => (typeof c === 'number' || typeof c === 'string') && /^[123]$/.test(String(c)) ? Number(c) : null;
        if (!Array.isArray(b.clases) || b.clases.some(c => clase(c) === null)) return { error: 'Clase inválida' };
        clases = [...new Set(b.clases.map(clase))].sort();
    }

    const filtros = {
        op,
        desde: desde.valor,
        hasta: hasta.valor,
        // Las tres clases juntas es lo mismo que no filtrar por clase
        clases: clases.length === 3 ? [] : clases,
        calibracion: b.calibracion === true
    };

    if (!filtros.op && !filtros.desde && !filtros.hasta && !filtros.clases.length) {
        return { error: 'Completá al menos un filtro (OP, fechas o clase)' };
    }
    if (filtros.desde && filtros.hasta && filtros.desde > filtros.hasta) {
        return { error: 'La fecha "desde" es posterior a la fecha "hasta"' };
    }

    return { filtros };
}

// Texto legible y nombre de ZIP a partir de los filtros.
function describirFiltros(f) {

    const ddmmaaaa = t => `${t.slice(8, 10)}/${t.slice(5, 7)}/${t.slice(0, 4)}`;
    const texto = [];
    const nombre = ['FlujoDisperso'];

    if (f.op) {
        texto.push(`OP ${f.op}`);
        nombre.push(`OP${f.op.replace(/[^A-Za-z0-9-]+/g, '-')}`);
    }
    if (f.clases.length) {
        texto.push(`clase ${f.clases.map(c => `C${c}`).join(' y ')}`);
        nombre.push(f.clases.map(c => `C${c}`).join('-'));
    }
    if (f.desde || f.hasta) {
        texto.push(`fechas ${f.desde ? ddmmaaaa(f.desde) : 'inicio'} a ${f.hasta ? ddmmaaaa(f.hasta) : 'hoy'}`);
        nombre.push(`${f.desde || 'inicio'}_a_${f.hasta || 'hoy'}`);
    }
    if (f.calibracion) {
        texto.push('con calibraciones');
        nombre.push('con-calibraciones');
    }

    return { texto: texto.join(' · '), nombreZip: `${nombre.join('_')}.zip` };
}

const MSG_SIN_CONEXION = 'Sin conexión con la base de ensayos. Avisá al administrador.';

function responderError(res, err) {

    console.error('Visor de flujo disperso:', err.message);

    // ELOGIN = usuario o contraseña incorrectos (para el usuario, también es "sin conexión").
    if (!estaConfigurado() || err.code === 'ELOGIN' || esErrorDeConexion(err)) {
        return res.status(503).json({ error: MSG_SIN_CONEXION });
    }

    // 208 = "Invalid object name": la tabla todavía no existe en la base.
    if (err.number === 208) {
        return res.status(503).json({ error: 'Todavía no hay reportes de flujo disperso: falta crear la tabla en la base (script sql/ndt_reporte_cano.sql). Avisá al administrador.' });
    }

    // 229 = permiso denegado: la cuenta de lectura no puede hacer SELECT sobre la tabla.
    if (err.number === 229) {
        return res.status(503).json({ error: 'La cuenta de lectura de la base no tiene permiso sobre la tabla de flujo disperso. Avisá al administrador.' });
    }

    res.status(500).json({ error: 'Error consultando los reportes de flujo disperso' });
}

module.exports = function montarVisorFlujo(app, { requierePermiso, requierePermisoPagina }) {

    const permiso = requierePermiso('visor');

    app.get('/visor-flujo', requierePermisoPagina('visor'), (req, res) => {
        res.sendFile(path.join(__dirname, '..', 'protegido', 'visor-flujo.html'));
    });

    app.get('/api/flujo/ops', permiso, async (req, res) => {
        try {
            res.json(await consultas.listarOps());
        } catch (err) {
            responderError(res, err);
        }
    });

    app.get('/api/flujo/canos', permiso, async (req, res) => {

        const op = textoValido(req.query.op, 50);
        if (!op) return res.status(400).json({ error: 'Falta la OP' });

        try {
            res.json(await consultas.listarCanos(op));
        } catch (err) {
            responderError(res, err);
        }
    });

    app.get('/api/flujo/reportes', permiso, async (req, res) => {

        const op = textoValido(req.query.op, 50);
        const cano = textoValido(req.query.cano, 30);
        if (!op || !cano) return res.status(400).json({ error: 'Faltan la OP o el caño' });

        try {
            res.json(await consultas.listarReportes(op, cano));
        } catch (err) {
            responderError(res, err);
        }
    });

    // ---------------- Descarga masiva ----------------
    //
    // Un ZIP con un PDF por reporte (una pasada de un caño). Las rutas fijas
    // /api/flujo/lote... no chocan con /api/flujo/reportes/:id.

    app.post('/api/flujo/lote/contar', permiso, async (req, res) => {

        const { filtros, error } = leerFiltrosLote(req.body);
        if (error) return res.status(400).json({ error });

        try {
            const ids = await consultas.listarIdsLote(filtros);
            res.json({ total: ids.length, maximo: lote.MAXIMO_REPORTES });
        } catch (err) {
            responderError(res, err);
        }
    });

    app.post('/api/flujo/lote', permiso, async (req, res) => {

        const { filtros, error } = leerFiltrosLote(req.body);
        if (error) return res.status(400).json({ error });

        // Rechazo rápido; lote.iniciar() lo vuelve a verificar después de la
        // consulta, por si dos pedidos llegan casi juntos.
        if (lote.estado().estado === 'generando') {
            return res.status(409).json({ error: 'Ya hay una descarga masiva en curso', lote: lote.estado(req.usuario.usuario) });
        }

        try {
            const ids = await consultas.listarIdsLote(filtros);

            if (!ids.length) return res.status(400).json({ error: 'No hay reportes con esos filtros' });
            if (ids.length > lote.MAXIMO_REPORTES) {
                return res.status(400).json({ error: `Son ${ids.length} reportes; el máximo por descarga es ${lote.MAXIMO_REPORTES}. Achicá los filtros.` });
            }

            const { texto, nombreZip } = describirFiltros(filtros);

            lote.iniciar({ ids, filtros: texto, nombreZip, usuario: req.usuario.usuario });

            res.status(202).json(lote.estado(req.usuario.usuario));

        } catch (err) {
            if (err.status === 409) {
                return res.status(409).json({ error: err.message, lote: lote.estado(req.usuario.usuario) });
            }
            responderError(res, err);
        }
    });

    app.get('/api/flujo/lote', permiso, (req, res) => {
        res.json(lote.estado(req.usuario.usuario));
    });

    app.post('/api/flujo/lote/cancelar', permiso, (req, res) => {
        const r = lote.cancelar(req.usuario.usuario, req.usuario.esAdmin);
        if (!r.ok) return res.status(r.status).json({ error: r.error });
        res.json(lote.estado(req.usuario.usuario));
    });

    app.get('/api/flujo/lote/zip', permiso, (req, res) => {
        const listo = lote.archivoListo();
        if (!listo) return res.status(404).json({ error: 'No hay ningún ZIP listo para descargar' });
        res.download(listo.archivo, listo.nombre);
    });

    // ---------------- Reporte individual ----------------

    // Reporte completo (con la traza del gráfico y la lista de fallas)
    async function cargarReporte(req, res) {

        if (!/^\d{1,15}$/.test(req.params.id)) {
            res.status(400).json({ error: 'Reporte inválido' });
            return null;
        }

        const reporte = await consultas.obtenerReporte(parseInt(req.params.id, 10));

        if (!reporte) {
            res.status(404).json({ error: 'No existe ese reporte' });
            return null;
        }

        return reporte;
    }

    app.get('/api/flujo/reportes/:id', permiso, async (req, res) => {
        try {
            const reporte = await cargarReporte(req, res);
            if (reporte) res.json(reporte);
        } catch (err) {
            responderError(res, err);
        }
    });

    app.get('/api/flujo/reportes/:id/pdf', permiso, async (req, res) => {
        try {
            const reporte = await cargarReporte(req, res);
            if (!reporte) return;

            const pdf = await generarPdfReporte(reporte, req.usuario.usuario);

            // "inline": se abre en el visor de PDF del navegador. Una descarga
            // forzada ("attachment") la bloquean Chrome/Edge/Brave porque la
            // app corre en http://. El nombre igual se usa al guardarlo.
            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Disposition', `inline; filename="${nombreArchivoPdf(reporte)}"`);
            res.send(pdf);
        } catch (err) {
            responderError(res, err);
        }
    });
};
