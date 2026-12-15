// En las pruebas, ./firebase.js se reemplaza por un Firestore en memoria: nunca se toca la base real.
import { registerHooks } from 'node:module';

const falso = new URL('./firestore-memoria.js', import.meta.url).href;
registerHooks({
  resolve: (especificador, contexto, siguiente) => (/\/firebase\.js$/.test(especificador) && contexto.parentURL?.includes('/apps/api/')
    ? { url: falso, shortCircuit: true }
    : siguiente(especificador, contexto)),
});
