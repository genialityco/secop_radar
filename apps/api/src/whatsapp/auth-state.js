// Equivalente a `useMultiFileAuthState` de Baileys, pero guardando cada "archivo"
// (credenciales + claves Signal) como un documento de Firestore. Así la vinculación
// por QR sobrevive a reinicios y despliegues sin depender del disco.
// Adaptado de GEN-Tasks (backend/src/whatsapp/whatsapp-web-auth-state.ts).

const LOTE = 400; // Firestore admite hasta 500 escrituras por lote

export async function usarAuthEnFirestore(baileys, coleccion) {
  const { BufferJSON, initAuthCreds, proto } = baileys;
  // Los ids de las claves contienen "/" y ":" (no válidos como id de documento).
  const docDe = (archivo) => coleccion.doc(encodeURIComponent(archivo));

  const leer = async (archivo) => {
    const snap = await docDe(archivo).get();
    const crudo = snap.exists ? snap.get('data') : undefined;
    return crudo ? JSON.parse(crudo, BufferJSON.reviver) : null;
  };

  const creds = (await leer('creds')) ?? initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (tipo, ids) => {
          const datos = {};
          await Promise.all(ids.map(async (id) => {
            let valor = await leer(`${tipo}-${id}`);
            if (tipo === 'app-state-sync-key' && valor) valor = proto.Message.AppStateSyncKeyData.fromObject(valor);
            if (valor) datos[id] = valor;
          }));
          return datos;
        },
        set: async (datos) => {
          const ops = [];
          for (const categoria of Object.keys(datos)) {
            for (const [id, valor] of Object.entries(datos[categoria] ?? {})) ops.push({ archivo: `${categoria}-${id}`, valor });
          }
          for (let i = 0; i < ops.length; i += LOTE) {
            const lote = coleccion.firestore.batch();
            for (const { archivo, valor } of ops.slice(i, i + LOTE)) {
              if (valor) lote.set(docDe(archivo), { data: JSON.stringify(valor, BufferJSON.replacer) });
              else lote.delete(docDe(archivo));
            }
            await lote.commit();
          }
        },
      },
    },
    guardarCreds: async () => {
      await docDe('creds').set({ data: JSON.stringify(creds, BufferJSON.replacer) });
    },
  };
}
