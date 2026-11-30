// Carga apps/api/.env si existe (Node >= 20.12 trae process.loadEnvFile).
// Se importa antes que cualquier otro módulo de la API.
import fs from 'node:fs';

if (fs.existsSync('.env')) process.loadEnvFile('.env');
