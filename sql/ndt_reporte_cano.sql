-- Tabla de los reportes de inspección electromagnética (flujo disperso).
--
-- La llena el programa NDT-Inspección (una fila por caño inspeccionado, al terminar de pasar) y la lee el
-- Visor de Flujo Disperso del SCADA. Es la misma tabla que crea herramientas\crear_tabla_sql_server.sql del
-- proyecto NDT-Inspección: si se cambia una, cambiar la otra.
--
-- Pasos:
--   1. Ejecutarla en la base donde se quiere guardar (por omisión el SCADA lee la base de PH_SQL_DATABASE,
--      "Automatizacion"; con NDT_SQL_TABLA se puede usar otro nombre de tabla en esa misma base).
--   2. Crear una cuenta propia para el programa NDT-Inspección y completar con sus datos base_sql.ini en la PC
--      de las placas (servidor, base, usuario y contraseña). El programa inserta con
--      "IF NOT EXISTS (SELECT ... WHERE IdReporte = ?) INSERT ...": necesita SELECT e INSERT, nada más.
--        -- en master:
--        CREATE LOGIN ndt_inspeccion WITH PASSWORD = '<contraseña larga y única>';
--        -- en la base elegida, después de crear la tabla:
--        CREATE USER ndt_inspeccion FOR LOGIN ndt_inspeccion;
--        GRANT SELECT, INSERT ON dbo.NDT_ReporteCano TO ndt_inspeccion;
--   3. Darle SELECT sobre la tabla a la cuenta de lectura del SCADA (PH_SQL_USER):
--        GRANT SELECT ON dbo.NDT_ReporteCano TO [cuenta_de_lectura];
--      Si esa cuenta ya es db_datareader de la base, no hace falta.
--
-- FallasJson: [{"mm":..., "amplitud":..., "nivel":"critica"|"menor"}], mm desde la punta.
-- TrazaJson: [[mm, amplitud], ...] = el gráfico del caño.

CREATE TABLE dbo.NDT_ReporteCano (
    Id BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_NDT_ReporteCano PRIMARY KEY,
    IdReporte UNIQUEIDENTIFIER NOT NULL,
    FechaHora DATETIME2(0) NOT NULL,
    Equipo NVARCHAR(64) NULL,
    OrdenProduccion NVARCHAR(50) NULL,
    Cano NVARCHAR(30) NOT NULL,
    Calibracion BIT NOT NULL,
    LargoMm DECIMAL(9,1) NULL,
    LargoPies DECIMAL(8,2) NULL,
    Clase TINYINT NOT NULL,
    FallasCriticas INT NOT NULL,
    FallasMenores INT NOT NULL,
    AmplitudMaxima DECIMAL(9,2) NULL,
    UmbralCritico DECIMAL(9,2) NOT NULL,
    UmbralMenor DECIMAL(9,2) NOT NULL,
    MascaraEntradaMm DECIMAL(9,1) NOT NULL,
    MascaraSalidaMm DECIMAL(9,1) NOT NULL,
    ClienteDiseno NVARCHAR(100) NULL,
    Lote NVARCHAR(50) NULL,
    Especificacion NVARCHAR(100) NULL,
    Operador NVARCHAR(100) NULL,
    Locacion NVARCHAR(100) NULL,
    Diametro NVARCHAR(30) NULL,
    Pared NVARCHAR(30) NULL,
    Grado NVARCHAR(30) NULL,
    Peso NVARCHAR(30) NULL,
    Conexiones NVARCHAR(50) NULL,
    Rango NVARCHAR(30) NULL,
    DatosOrdenJson NVARCHAR(MAX) NULL,
    FallasJson NVARCHAR(MAX) NULL,
    TrazaJson NVARCHAR(MAX) NULL,
    RecibidoEn DATETIME2(0) NOT NULL CONSTRAINT DF_NDT_ReporteCano_RecibidoEn DEFAULT SYSDATETIME(),
    CONSTRAINT UQ_NDT_ReporteCano_IdReporte UNIQUE (IdReporte)
);
GO

CREATE INDEX IX_NDT_ReporteCano_Orden ON dbo.NDT_ReporteCano (OrdenProduccion, Cano);
CREATE INDEX IX_NDT_ReporteCano_FechaHora ON dbo.NDT_ReporteCano (FechaHora);
GO
