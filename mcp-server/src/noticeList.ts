import type { Client } from '../../src/types';
import { isClientStarredOnDay } from '../../src/utils/clientDays';
import { agendaFor, clientDays, dayList, weekdayOf, whatsappOf } from './views';

// A quién se le manda el aviso de las 9 y el recordatorio de las 18, con qué
// texto y a qué número (Jonathan, 27/11/2026). Hasta ahora lo decidía cada
// pasada leyendo las reglas en texto; acá son datos: las excepciones viven en
// un archivo de la skill de avisos y todo lo demás sigue el criterio común
// (estrella, pedido de una vez, registro de lo ya enviado).

export interface NoticeException {
  clave: string;
  nombre: string;
  direccion?: string;
  /** Todas las fichas de la persona: agenda, directorio y pedidos de una vez. */
  fichas: string[];
  aviso: boolean;
  recordatorio: boolean;
  /** Reemplaza «por tu casa» en el aviso de la mañana. */
  reemplazo_por_tu_casa?: string;
  /** en_lugar: el mensaje va a esas fichas y no al cliente; ademas: a los dos. */
  destinatarios?: { modo: 'en_lugar' | 'ademas'; a: Array<{ ficha: string; nombre: string }>; independientes?: boolean };
  /** Texto propio en vez de la plantilla: nombre de una lista de variantes de `textos.propios`. */
  texto_propio?: string;
  /** Si está, el texto propio vale solo para repartos de ese día de semana. */
  texto_propio_dia?: string;
  /** El aviso se manda aunque su chat esté excluido de la API (no se le contesta, pero recibe el aviso). */
  aviso_aunque_excluido?: boolean;
  /** listo: si no contestó el aviso no se le recuerda y se marca Listo. */
  si_no_contesta?: 'listo';
  motivo?: string;
}

export interface NoticeRules {
  excepciones: NoticeException[];
  textos?: { recordatorio?: string; propios?: Record<string, string[]> };
}

export type NoticeKind = 'aviso' | 'recordatorio';

/** Un reparto fuera de lo común (feriados): otro texto, otro día de envío o todos los clientes de un día. */
export interface SpecialDate {
  /** Fecha del reparto. */
  reparto: string;
  /** Día en que se mandan el aviso y el recordatorio, si no es el día hábil anterior (por ejemplo un domingo). */
  enviar_el?: string;
  /** Día de semana de los clientes a los que les toca. */
  dia?: string;
  /** true: a todos los clientes de `dia`, tengan o no visita esa fecha (salvo quien ya tiene pedido de una vez ese día). */
  todos_los_del_dia?: boolean;
  /** true: no rigen las excepciones «sin aviso» ni «sin recordatorio». */
  sin_exclusiones?: boolean;
  /** true: el aviso también le llega a quien ya tiene estrella y a quien escribió desde ayer. */
  con_estrella?: boolean;
  /** Texto del aviso en lugar de la plantilla (con «por tu casa» una vez, para los comercios). */
  aviso?: string;
  /** Párrafo que se agrega al final del recordatorio. */
  recordatorio_extra?: string;
  /** Texto en lugar del texto propio de un cliente (por el nombre de su lista de variantes). */
  propios?: Record<string, string>;
  /** Los pedidos de una vez de esa fecha se ordenan como la lista de ese día de semana. */
  orden_como?: string;
  /** Momentos («aaaa-mm-dd hh:mm») en que se ordenan. */
  orden_horas?: string[];
}

export interface ProgressEntry { status?: string; confirmed_at?: string; updated_at?: string; note?: string; client?: string }
/** Registro de una fecha de reparto (state/AAAA-MM-DD.json → clients). */
export type Progress = Record<string, ProgressEntry>;

export interface NoticeItem {
  posicion: number;
  cliente_id: string;
  cliente: string;
  /** A quién le llega (el cliente o su familiar). */
  destinatario: string;
  destinatario_id: string;
  telefono: string;
  texto: string;
  /** Cómo pedírselo a mandar_avisos sin escribir el texto: la plantilla y, si hace falta, el cambio. Sin plantilla, va `texto`. */
  plantilla?: 'aviso_manana' | 'recordatorio';
  reemplazar?: string[];
  /** Cómo se identifica en el registro: la ficha o «ficha::dest:nombre» con dos destinatarios. */
  clave: string;
  excepcion?: string;
  /** Solo recordatorio: si escribió desde esa hora, ya respondió. */
  frenar_si_escribio_desde?: string;
  /** Dos destinatarios de una misma visita: si uno contestó, no se le recuerda al otro. */
  grupo?: string;
  aunque_excluido?: boolean;
  /** Fecha especial: se manda aunque el cliente haya escrito desde ayer. */
  sin_frenar?: boolean;
}

export interface NoticeSkip {
  posicion: number;
  cliente_id: string;
  cliente: string;
  motivo: string;
  /** Lo que hay que hacer en lugar de mandar (Listo si no contestó). */
  accion?: 'listo_si_no_contesto';
  desde?: string;
}

export interface NoticeList {
  fecha: string;
  tipo: NoticeKind;
  mandar: NoticeItem[];
  omitidos: NoticeSkip[];
  /** Casos que el programa no resuelve solo: van a Jonathan. */
  revisar: NoticeSkip[];
}

const normalize = (value: unknown): string => String(value || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const slug = (value: string): string => normalize(value).replace(/ /g, '-');

/** La excepción de una ficha: por id, por la misma persona (customerId) o por nombre y dirección iguales. */
export const exceptionFor = (client: Client, clients: Client[], rules: NoticeRules): NoticeException | null => {
  const byId = rules.excepciones.find((exception) => exception.fichas.includes(client.id));
  if (byId) return byId;
  const person = client.customerId || '';
  if (person) {
    const same = rules.excepciones.find((exception) => exception.fichas.some((id) => {
      const listed = clients.find((candidate) => candidate.id === id);
      return id === person || (listed?.customerId || listed?.id) === person;
    }));
    if (same) return same;
  }
  const name = normalize(client.name);
  const address = normalize(client.address);
  if (!name || !address) return null;
  return rules.excepciones.find((exception) => normalize(exception.nombre) === name && normalize(exception.direccion) === address) || null;
};

const uyStamp = (iso: string | undefined): string | undefined => {
  if (!iso) return undefined;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return undefined;
  return new Date(date.getTime() - 3 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
};

/** Entradas del registro de esa ficha (la clave termina en su id, con o sin «::dest:…»). */
const entriesOf = (progress: Progress, id: string): Array<[string, ProgressEntry]> =>
  Object.entries(progress).filter(([key]) => (key.split('|').pop() || '').split('::')[0] === id);

const entryFor = (progress: Progress, id: string, recipient: string, shared: boolean): ProgressEntry | undefined => {
  const entries = entriesOf(progress, id);
  if (!shared) return entries.find(([, entry]) => entry.status === 'sent')?.[1] || entries[0]?.[1];
  const tag = slug(recipient);
  const first = normalize(recipient).split(' ')[0];
  const own = entries.filter(([key, entry]) => key.includes(`::dest:${tag}`) || key.includes(`::dest:${first}`)
    || normalize(entry.note).includes(first));
  return own.find(([, entry]) => entry.status === 'sent')?.[1] || own[0]?.[1];
};

/** Número de semana (lunes a domingo) para rotar el texto propio sin repetir el de la semana anterior. */
const weekIndex = (isoDate: string): number => Math.floor((new Date(`${isoDate}T12:00:00Z`).getTime() / 86400e3 + 3) / 7);

/** La variante que toca esa semana: rota en orden, así nunca repite la de la semana anterior. */
export const variantFor = (isoDate: string, variants: string[]): string => variants[weekIndex(isoDate) % variants.length];

export interface NoticeListOptions {
  clients: Client[];
  date: string;
  kind: NoticeKind;
  rules: NoticeRules;
  /** Plantilla del aviso de mañana (Ajustes de la app). */
  template: string;
  /** Registro de avisos de esa fecha. */
  firstPass?: Progress;
  /** Registro de recordatorios de esa fecha. */
  secondPass?: Progress;
  /** Si la fecha del reparto es especial (feriados). */
  special?: SpecialDate;
}

export const buildNoticeList = (options: NoticeListOptions): NoticeList => {
  const { clients, date, kind, rules, template, firstPass = {}, secondPass = {}, special } = options;
  const result: NoticeList = { fecha: date, tipo: kind, mandar: [], omitidos: [], revisar: [] };
  const everyone = !!(special?.todos_los_del_dia && special.dia);
  const day = everyone ? special!.dia! : weekdayOf(date);
  const reminder = `${rules.textos?.recordatorio || ''}${rules.textos?.recordatorio && special?.recordatorio_extra ? `\n\n${special.recordatorio_extra}` : ''}`;
  const person = (client: Client) => client.customerId || client.id;
  const done = kind === 'aviso' ? firstPass : secondPass;

  const entries = everyone
    ? dayList(clients, day).map((client, index) => ({ client, position: index + 1 })).filter((entry) => !entry.client.isNote && entry.client.freq !== 'once')
    : agendaFor(clients, date).filter((entry) => entry.occurrence === date && !entry.client.isNote).map(({ client, position }) => ({ client, position }));
  entries.forEach(({ client, position }) => {
    // Lo especial rige para los clientes de ese día de semana.
    const extra = special && (everyone || !special.dia || clientDays(client).includes(special.dia)) ? special : undefined;
    const base = { posicion: position, cliente_id: client.id, cliente: client.name };
    const skip = (motivo: string, extra: Partial<NoticeSkip> = {}) => { result.omitidos.push({ ...base, motivo, ...extra }); };
    const review = (motivo: string) => { result.revisar.push({ ...base, motivo }); };
    if (client.freq === 'once') return skip('pedido de una vez');
    if (everyone && clients.some((other) => other.freq === 'once' && !other.isNote && other.specificDate === date && person(other) === person(client))) {
      return skip('ya tiene pedido agendado para ese día');
    }
    if (!(extra?.con_estrella && kind === 'aviso') && isClientStarredOnDay(client, day)) return skip('favorito (estrella)');
    const exception = exceptionFor(client, clients, rules);
    if (exception && kind === 'aviso' && !exception.aviso && !extra?.sin_exclusiones) return skip(`excluido: ${exception.motivo || exception.clave}`);
    if (exception && kind === 'recordatorio' && !exception.recordatorio && !extra?.sin_exclusiones) {
      if (exception.si_no_contesta !== 'listo') return skip(`sin recordatorio: ${exception.motivo || exception.clave}`);
      const first = entryFor(firstPass, client.id, client.name, false);
      if (first?.status !== 'sent') return skip('sin aviso inicial verificado');
      return skip(exception.motivo || 'Listo si no contestó', { accion: 'listo_si_no_contesto', desde: uyStamp(first.confirmed_at || first.updated_at) });
    }

    const relatives = (exception?.destinatarios?.a || []).map((relative) => ({
      ficha: clients.find((candidate) => candidate.id === relative.ficha), nombre: relative.nombre, id: relative.ficha,
    }));
    const mode = exception?.destinatarios?.modo;
    const recipients = [
      ...(mode === 'en_lugar' ? [] : [{ ficha: client as Client | undefined, nombre: client.name, id: client.id }]),
      ...relatives,
    ];
    const shared = recipients.length > 1;

    let text = extra ? reminder : rules.textos?.recordatorio || '';
    let via: Pick<NoticeItem, 'plantilla' | 'reemplazar'> = extra?.recordatorio_extra ? {} : { plantilla: 'recordatorio' };
    if (kind === 'aviso') {
      via = { plantilla: 'aviso_manana' };
      const wording = extra?.aviso || template;
      const ownSpecial = exception?.texto_propio ? extra?.propios?.[exception.texto_propio] : undefined;
      const ownName = exception?.texto_propio && (!exception.texto_propio_dia || exception.texto_propio_dia === day) ? exception.texto_propio : '';
      const own = ownName ? rules.textos?.propios?.[ownName] || [] : [];
      if (ownName && !own.length) return review(`faltan las variantes del texto propio «${ownName}»`);
      if (ownSpecial) { text = ownSpecial; via = {}; }
      else if (own.length) { text = variantFor(date, own); via = {}; }
      else if (exception?.reemplazo_por_tu_casa) {
        if (wording.split('por tu casa').length !== 2) return review('el texto del aviso no dice «por tu casa» una sola vez: no se pudo cambiar');
        text = wording.replace('por tu casa', exception.reemplazo_por_tu_casa);
        via = extra?.aviso ? {} : { plantilla: 'aviso_manana', reemplazar: [`por tu casa=>${exception.reemplazo_por_tu_casa}`] };
      } else { text = wording; if (extra?.aviso) via = {}; }
    }
    if (!text) return review(kind === 'aviso' ? 'falta la plantilla del aviso' : 'falta el texto del recordatorio');

    recipients.forEach((recipient) => {
      const who = { ...base, destinatario: recipient.nombre, destinatario_id: recipient.id };
      const key = shared ? `${client.id}::dest:${slug(recipient.nombre)}` : client.id;
      const already = entryFor(done, client.id, recipient.nombre, shared);
      if (already?.status === 'sent') {
        return result.omitidos.push({ ...base, motivo: `${kind === 'aviso' ? 'aviso' : 'recordatorio'} ya enviado${shared ? ` a ${recipient.nombre}` : ''}` });
      }
      let since: string | undefined;
      if (kind === 'recordatorio') {
        const first = entryFor(firstPass, client.id, recipient.nombre, shared);
        if (first?.status !== 'sent') {
          // Sin aviso de la mañana no se manda el recordatorio: lo decide Jonathan.
          return result.revisar.push({ ...base, motivo: `sin aviso inicial verificado${shared ? ` a ${recipient.nombre}` : ''}: no se le manda el recordatorio` });
        }
        since = uyStamp(first.confirmed_at || first.updated_at);
      }
      const phone = recipient.ficha ? whatsappOf(recipient.ficha) : '';
      if (!phone) return result.revisar.push({ ...base, motivo: `${recipient.nombre} no tiene WhatsApp en la ficha` });
      return result.mandar.push({
        ...who, telefono: phone, texto: text, ...via, clave: key,
        ...(exception ? { excepcion: exception.clave } : {}),
        ...(since ? { frenar_si_escribio_desde: since } : {}),
        ...(shared && !exception?.destinatarios?.independientes ? { grupo: client.id } : {}),
        ...(exception?.aviso_aunque_excluido ? { aunque_excluido: true } : {}),
        ...(extra?.con_estrella && kind === 'aviso' ? { sin_frenar: true } : {}),
      });
    });
    return undefined;
  });
  return result;
};
