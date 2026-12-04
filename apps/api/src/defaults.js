// Configuración inicial. Todo esto se puede editar desde la pestaña "Configuración".
// Escriba las palabras CON tildes y eñes: así coinciden con y sin tilde en SECOP.
import { MODALIDADES } from '@secop/shared';

export const DEFAULTS = {
  perfiles: [
    {
      id: 'bienestar',
      nombre: 'Bienestar y cierre de año',
      peso: 3,
      activo: true,
      palabras: [
        'bienestar', 'cierre de gestión', 'fin de año', 'navideño', 'navideña', 'navidad',
        'novena', 'integración', 'celebración', 'día de la familia', 'clausura',
        'reconocimiento a los servidores', 'estímulos e incentivos', 'evento de cierre',
      ],
    },
    {
      id: 'eventos',
      nombre: 'Eventos, congresos y activaciones',
      peso: 3,
      activo: true,
      palabras: [
        'evento', 'operador logístico', 'operador de eventos', 'congreso', 'simposio',
        'seminario', 'foro', 'feria', 'lanzamiento', 'conferencia', 'convención',
        'rueda de negocios', 'evento virtual', 'evento híbrido', 'streaming',
        'transmisión en vivo', 'activación de marca', 'encuentro de egresados',
      ],
    },
    {
      id: 'plataformas',
      nombre: 'Plataformas y e-learning',
      peso: 4,
      activo: true,
      palabras: [
        'plataforma virtual', 'plataforma educativa', 'plataforma tecnológica', 'plataforma web',
        'e-learning', 'elearning', 'aula virtual', 'LMS', 'curso virtual', 'cursos virtuales',
        'gamificación', 'gamificada', 'gamificado', 'objetos virtuales de aprendizaje',
        'banco de preguntas', 'moodle', 'formación virtual', 'capacitación virtual',
        'aplicación móvil', 'aplicativo', 'PWA', 'software educativo',
      ],
    },
    {
      id: 'ia_interactivos',
      nombre: 'Tótems, IA e interactivos',
      peso: 4,
      activo: true,
      palabras: [
        'tótem', 'tótems', 'kiosco', 'kiosko', 'pantalla interactiva', 'pantallas interactivas',
        'inteligencia artificial', 'chatbot', 'asistente virtual', 'realidad virtual',
        'realidad aumentada', 'metaverso', 'holograma', 'holográfico', 'experiencia inmersiva',
        'experiencias inmersivas', 'interactivo', 'interactiva', 'simulador',
      ],
    },
    {
      id: 'contenido',
      nombre: 'Contenido digital y museografía',
      peso: 3,
      activo: true,
      palabras: [
        'contenido digital', 'contenidos digitales', 'producción audiovisual', 'piezas digitales',
        'piezas comunicativas', 'museografía', 'museográfico', 'centro de ciencia',
        'exposición', 'sala interactiva', 'marketing digital', 'estrategia digital',
        'neuromarketing', 'divulgación', 'apropiación social',
      ],
    },
    {
      id: 'academico',
      nombre: 'Capacitación y eventos académicos',
      peso: 2,
      activo: true,
      palabras: [
        'evento académico', 'eventos académicos', 'jornada académica', 'semana de la ciencia',
        'diplomado', 'capacitación', 'taller', 'formación', 'olimpiadas', 'innovación',
        'transformación digital', 'apropiación tecnológica',
      ],
    },
  ],

  // Si el NOMBRE del proceso contiene alguna de estas, se descarta.
  exclusiones: [
    'servicios profesionales', 'apoyo a la gestión', 'mantenimiento preventivo',
    'obra civil', 'combustible', 'dotación', 'vigilancia', 'aseo y cafetería',
    'transporte escolar', 'alimentación escolar', 'medicamentos', 'arrendamiento de inmueble',
    'póliza', 'seguros', 'tiquetes aéreos', 'bono', 'refrigerios', 'alumbrado',
  ],

  // Modalidades que se consultan (la contratación directa sin ofertas queda fuera).
  modalidades: MODALIDADES.filter((m) => m !== 'Contratación directa'),

  // Puntos extra según la modalidad.
  bonusModalidad: {
    'Mínima cuantía': 3,
    'Solicitud de información a los Proveedores': 1,
    'Contratación régimen especial (con ofertas)': 2,
    'Contratación régimen especial': 1,
  },

  // Filtro opcional por departamento (vacío = todo el país).
  departamentos: [],

  alerta: {
    activa: true,
    hora: '07:00',
    dias: [1, 2, 3, 4, 5], // 0=domingo … 6=sábado
    diasAtras: 5, // ventana a revisar: el dataset abierto llega con ~2 días de retraso; lo repetido no se vuelve a avisar
    puntajeMinimo: 6,
    valorMinimo: 0,
    // WhatsApp: 'meta' = API oficial (plantilla) · 'web' = WhatsApp Web con Baileys (texto libre, grupos)
    canal: 'meta',
    telefonos: [], // ej. 573001234567 (o 3001234567: se agrega el 57)
    grupos: [], // solo canal 'web': [{ id: '…@g.us', nombre }]
    plantilla: process.env.WHATSAPP_TEMPLATE_NAME || '', // canal 'meta': plantilla aprobada con un parámetro {{1}}
    idioma: process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'es',
    maxMensajes: 10, // canal 'meta': mensajes por número en cada ejecución; el resto queda en la Bandeja
    maxProcesosWeb: 15, // canal 'web': oportunidades en el resumen
    avisarCierres: true, // recordar procesos en seguimiento que cierran en < 48 h
    // Revisión cada hora (a los :30, los días de arriba): avisa de inmediato lo nuevo con puntaje
    // alto. Lo avisado ya no se repite en la alerta diaria. El dataset se carga una vez al día:
    // esto avisa poco después de cada carga, en vez de esperar a la hora de la alerta.
    cadaHoraActiva: false,
    cadaHoraPuntaje: 15,
    cadaHoraDesde: 7, // primera y última hora (Colombia) en que se revisa
    cadaHoraHasta: 19,
  },
};
