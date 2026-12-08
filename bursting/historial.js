// ======================================================
// PANTALLA DE BURSTING: HISTORIAL DEL GRÁFICO
// ======================================================
//
// Una muestra por lectura del PLC (alrededor de una por segundo) en data/bursting.db, para poder
// volver atrás en el gráfico. Se conservan DIAS_GUARDADOS días: lo más viejo se borra y SQLite
// reutiliza ese lugar, así que el archivo deja de crecer.
//
// Base aparte de recetas.db (recibe una escritura por segundo) y FUERA de los backups: es un
// historial que se pisa solo. Los ensayos terminados se siguen guardando como siempre.
//
// Nada de acá puede tirar abajo el programa: si la base falla se avisa una vez en el log y la
// pantalla sigue andando en vivo.

const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');

const DIAS_GUARDADOS = 31;
const MAXIMO_FILAS = 2500;              // un tramo de algo más de 30 min
const SEPARACION_ENSAYOS_MS = 30000;    // con M12 apagada menos que esto, es el mismo ensayo
const MAXIMO_ENSAYOS = 2000;

module.exports = function abrirHistorial(carpeta = path.join(__dirname, '..', 'data')) {

    let db = null;
    let fallando = false;

    const pedir = (metodo, sql, params = []) => new Promise((resolve, reject) => {
        db[metodo](sql, params, (err, filas) => err ? reject(err) : resolve(filas));
    });

    const lista = (async () => {

        fs.mkdirSync(carpeta, { recursive: true });

        await new Promise((resolve, reject) => {
            db = new sqlite3.Database(path.join(carpeta, 'bursting.db'), err => err ? reject(err) : resolve());
        });

        db.configure('busyTimeout', 5000);

        await pedir('run', 'PRAGMA journal_mode = WAL');
        await pedir('run', 'PRAGMA synchronous = NORMAL');

        // hora: milisegundos. valvulas: 1 = baja, 2 = sube. Sin dato (PLC sin respuesta) = NULL.
        await pedir('run', `
            CREATE TABLE IF NOT EXISTS muestras (
                hora INTEGER PRIMARY KEY,
                presion INTEGER, ensayando INTEGER, valvulas INTEGER, rpm INTEGER,
                sp INTEGER, op INTEGER, cano INTEGER
            )
        `);
        await pedir('run', 'CREATE INDEX IF NOT EXISTS muestras_de_ensayo ON muestras (hora) WHERE ensayando = 1');
    })();

    lista.catch(err => console.error('No se pudo abrir el historial de Bursting:', err.message));

    async function guardar(m) {
        try {
            await lista;
            await pedir('run', 'INSERT OR REPLACE INTO muestras VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                [m.hora, m.presion, m.ensayando, m.valvulas, m.rpm, m.sp, m.op, m.cano]);
            fallando = false;
        } catch (err) {
            if (!fallando) console.error('No se pudo guardar el historial de Bursting:', err.message);
            fallando = true;
        }
    }

    async function purgar() {
        await lista;
        await pedir('run', 'DELETE FROM muestras WHERE hora < ?', [Date.now() - DIAS_GUARDADOS * 24 * 60 * 60 * 1000]);
    }

    // Las muestras entre dos horas, y la hora de la más vieja que hay guardada.
    async function tramo(desde, hasta) {
        await lista;
        const filas = await pedir('all',
            'SELECT hora, presion, ensayando, valvulas, rpm, sp FROM muestras WHERE hora BETWEEN ? AND ? ORDER BY hora LIMIT ?',
            [desde, hasta, MAXIMO_FILAS]);
        const { hora: primera } = await pedir('get', 'SELECT MIN(hora) AS hora FROM muestras');
        return { primera, muestras: filas.map(f => [f.hora, f.presion, f.ensayando, f.valvulas, f.rpm, f.sp]) };
    }

    // Los ensayos que hay en el historial (tramos seguidos con M12 encendida), del más nuevo al más viejo.
    async function ensayos() {
        await lista;
        return pedir('all', `
            WITH de_ensayo AS (
                SELECT hora, presion, op, cano,
                       CASE WHEN hora - LAG(hora) OVER (ORDER BY hora) <= ? THEN 0 ELSE 1 END AS corte
                FROM muestras WHERE ensayando = 1
            ), numeradas AS (
                SELECT *, SUM(corte) OVER (ORDER BY hora) AS numero FROM de_ensayo
            )
            SELECT MIN(hora) AS desde, MAX(hora) AS hasta, MAX(presion) AS maxima, MAX(op) AS op, MAX(cano) AS cano
            FROM numeradas GROUP BY numero ORDER BY desde DESC LIMIT ?
        `, [SEPARACION_ENSAYOS_MS, MAXIMO_ENSAYOS]);
    }

    return { guardar, purgar, tramo, ensayos };
};
