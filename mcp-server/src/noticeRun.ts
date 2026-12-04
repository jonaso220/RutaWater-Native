import type { ProgressStatus } from './noticeFiles';
import type { NoticeItem, NoticeKind, NoticeSkip } from './noticeList';
import { weekdayOf } from './views';
import type { NoticeInput, NoticeResult } from './whatsappApi';

// Una corrida de avisos (9 hs) o recordatorios (18 hs) sin Claude (Jonathan,
// 2/12/2026). Hace lo mismo que hacían las pasadas programadas con
// lista_avisos y mandar_avisos: arma la lista, manda de a lotes por WhatsApp
// del Mac, anota cada resultado en el registro y deja para el vigilante o para
// Jonathan lo que no es mecánico. Acá está solo la lógica; quién lee la base,
// manda y avisa lo pone scripts/enviar-avisos.ts.

export interface RunItem extends NoticeItem { reparto: string }
export interface RunSkip extends NoticeSkip { reparto: string }
export interface RunList { mandar: RunItem[]; omitidos: RunSkip[]; revisar: RunSkip[] }
export interface SendOutcome { resultados: NoticeResult[]; alerta?: string }

export interface RunDeps {
  /** La lista de ese momento (fichas en vivo y registro recién leído). */
  list(kind: NoticeKind): Promise<RunList>;
  send(items: NoticeInput[]): Promise<SendOutcome>;
  /** Lo mismo que send sin apretar Enviar: dice qué pasaría con cada uno. */
  check(items: NoticeInput[]): Promise<SendOutcome>;
  wroteSince(clientId: string, since: string): Promise<'escribio' | 'no' | 'desconocido'>;
  record(kind: NoticeKind, item: { reparto: string; clave: string; cliente: string }, status: ProgressStatus, note: string, confirmedAt?: Date): void;
  /** Listo sin entrega en la fecha del reparto. */
  markDone(clientId: string): Promise<void>;
  notify(text: string): Promise<void>;
  pass(state: 'empieza' | 'termina'): Promise<void>;
  sleep(ms: number): Promise<void>;
  now(): Date;
  /** Jonathan dejó el archivo de pausa. */
  paused(): boolean;
}

export interface RunOptions {
  date: string;
  kind: NoticeKind;
  /** Muestra qué haría, sin mandar ni anotar nada. */
  dryRun: boolean;
  /** Tope de mensajes de la corrida. */
  cap: number;
  /** Hora límite: después no se manda. */
  deadline: Date;
  batch?: number;
  /** Espera entre reintentos cuando el Mac no puede (pantalla bloqueada, permiso). */
  retryMs?: number;
}

interface Who { cliente_id: string; cliente: string; clave: string }

export interface RunSummary {
  fecha: string;
  tipo: NoticeKind;
  prueba: boolean;
  enviados: Who[];
  /** Escribieron antes del envío: no se les mandó. */
  escribieron: Array<Who & { hora?: string }>;
  omitidos: Record<string, number>;
  pendientes: Array<{ cliente: string; motivo: string }>;
  inciertos: string[];
  /** Listo sin entrega por no contestar el aviso. */
  listos: string[];
  revisar: Array<{ cliente: string; motivo: string }>;
  /** Por qué se cortó antes del final: «pausa», «hora límite», «tope» o la alerta del envío. */
  cortado?: string;
}

const UY_OFFSET_MS = 3 * 3600e3;
const uyText = (date: Date): string => new Date(date.getTime() - UY_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ');
const fromUy = (text: string): Date => new Date(`${text.replace(' ', 'T')}:00-03:00`);
const label = (item: RunItem): string => (item.destinatario === item.cliente ? item.cliente : `${item.cliente} (a ${item.destinatario})`);
// -1700 «missing value» (4/12/2026): WhatsApp al frente pero todavía sin el foco en el campo de escribir.
const MAC_TRANSIENT = /-1728|-1700|AXFocusedUIElement/;

export const runNotices = async (options: RunOptions, deps: RunDeps): Promise<RunSummary> => {
  const { date, kind, dryRun, cap, deadline } = options;
  const size = options.batch || 7;
  const retryMs = options.retryMs ?? 600_000;
  const summary: RunSummary = {
    fecha: date, tipo: kind, prueba: dryRun, enviados: [], escribieron: [], omitidos: {}, pendientes: [], inciertos: [], listos: [], revisar: [],
  };
  if (!dryRun && deps.paused()) return { ...summary, cortado: 'pausa' };

  const today = uyText(deps.now()).slice(0, 10);
  // Para el aviso de la mañana, una respuesta desde ayer puede ser el pedido de esa visita.
  const sinceYesterday = new Date(fromUy(`${today} 00:00`).getTime() - 86_400_000);
  const atHour = (hour: string): Date => fromUy(`${today} ${hour}`);
  const toInput = (item: RunItem, real = true): NoticeInput => ({
    telefono: item.telefono, texto: item.texto, cliente: label(item),
    frenarDesde: item.frenar_si_escribio_desde ? fromUy(item.frenar_si_escribio_desde) : kind === 'aviso' && !item.sin_frenar ? sinceYesterday : undefined,
    ...(real && item.aunque_excluido ? { aunqueExcluido: true } : {}),
  });
  const skipNote = (hour?: string): string => (kind === 'aviso'
    ? `escribió desde ayer${hour ? ` (${hour})` : ''}: lo mira el vigilante`
    : `ya respondió${hour ? ` ${hour}` : ''}: lo toma el vigilante`);

  const settle = (item: RunItem, result: NoticeResult) => {
    const who: Who = { cliente_id: item.cliente_id, cliente: label(item), clave: item.clave };
    const save = (status: ProgressStatus, note: string, confirmedAt?: Date) => {
      if (!dryRun) deps.record(kind, { reparto: item.reparto, clave: item.clave, cliente: who.cliente }, status, note, confirmedAt);
    };
    if (result.estado === 'enviado' || result.estado === 'ya_enviado') {
      summary.enviados.push(who);
      save('sent', `programa, verificado ${result.hora || uyText(deps.now()).slice(11)}`, result.hora ? atHour(result.hora) : undefined);
    } else if (result.estado === 'escribio') {
      const hour = result.mensajes_del_cliente?.slice(-1)[0]?.hora.slice(11);
      summary.escribieron.push({ ...who, ...(hour ? { hora: hour } : {}) });
      save('skipped', skipNote(hour));
    } else if (result.estado === 'excluido') {
      summary.omitidos['chat excluido'] = (summary.omitidos['chat excluido'] || 0) + 1;
      save('skipped', 'chat excluido de la API');
    } else if (result.estado === 'incierto') {
      summary.inciertos.push(who.cliente);
      save('uncertain', result.motivo || 'se apretó Enviar y no figura como enviado');
    } else {
      const reason = result.motivo || 'no se pudo intentar';
      summary.pendientes.push({ cliente: who.cliente, motivo: reason });
      save('pending', reason);
    }
  };

  let toldMac = false;
  /** Manda un lote hasta dejar a cada uno con su resultado; si el Mac no puede, espera y reintenta. */
  const deliver = async (batch: RunItem[]) => {
    let remaining = batch;
    let quick = 0;
    while (remaining.length) {
      const outcome = await deps.send(remaining.map((item) => toInput(item)));
      const next: RunItem[] = [];
      const doubtful: Array<[RunItem, NoticeResult]> = [];
      let mac = '';
      let settled = 0;
      remaining.forEach((item, index) => {
        const result: NoticeResult = outcome.resultados[index] || { telefono: item.telefono, estado: 'sin_intentar' };
        if (result.estado === 'sin_intentar') next.push(item);
        else if (result.estado === 'no_enviado' && !/borrador/.test(result.motivo || '')) {
          next.push(item);
          mac = result.motivo || 'el Mac no pudo mandar.';
        } else if (result.estado === 'incierto') doubtful.push([item, result]);
        else { settle(item, result); settled += 1; }
      });
      // Se apretó Enviar y no apareció: al minuto se mira de nuevo si ya figura. Nunca se vuelve a apretar solo.
      for (const [item, result] of doubtful) {
        await deps.sleep(60_000);
        const again = (await deps.send([toInput(item)])).resultados[0];
        settle(item, again?.estado === 'ya_enviado' ? again : result);
        settled += 1;
      }
      const giveUp = (reason: string, why: string) => {
        summary.cortado = reason;
        next.forEach((item) => settle(item, { telefono: item.telefono, estado: 'no_enviado', motivo: why }));
      };
      if (outcome.alerta) return giveUp(outcome.alerta, 'sin intentar: se cortó la corrida');
      if (!next.length) return undefined;
      if (mac && MAC_TRANSIENT.test(mac) && quick < 3) {
        // Error pasajero de WhatsApp (1/12/2026): a los 20 s sale bien.
        quick += 1;
        await deps.sleep(20_000);
      } else if (mac) {
        if (deps.now().getTime() + retryMs >= deadline.getTime()) return giveUp('hora límite', mac);
        if (!toldMac) {
          toldMac = true;
          await deps.notify(`No puedo mandar los ${kind === 'aviso' ? 'avisos' : 'recordatorios'}: ${mac} Reintento cada ${Math.round(retryMs / 60_000)} minutos hasta las ${uyText(deadline).slice(11)}.`);
        }
        // Mientras espera, el vigilante sigue contestando.
        await deps.pass('termina');
        await deps.sleep(retryMs);
        if (deps.paused()) return giveUp('pausa', 'en pausa');
        await deps.pass('empieza');
        quick = 0;
      } else if (!settled) {
        return giveUp('no se pudo seguir mandando', 'no se pudo intentar');
      }
      remaining = next;
    }
    return undefined;
  };

  /** Dos destinatarios de una misma visita (recordatorio): si uno contestó, no se le recuerda a ninguno. */
  const withoutAnsweredGroups = async (batch: RunItem[]): Promise<RunItem[]> => {
    let rest = batch;
    for (const group of [...new Set(batch.map((item) => item.grupo).filter(Boolean))]) {
      const members = batch.filter((item) => item.grupo === group);
      const results = (await deps.check(members.map((item) => toInput(item, false)))).resultados;
      const answered = results.find((result) => result.estado === 'escribio');
      if (!answered) continue;
      members.forEach((item) => settle(item, { ...answered, telefono: item.telefono }));
      rest = rest.filter((item) => item.grupo !== group);
    }
    return rest;
  };

  /** Lo que haría con cada uno, sin mandar. Un chat excluido que igual recibe aviso no se puede mirar: se cuenta como envío. */
  const preview = async (batch: RunItem[]) => {
    const visible = batch.filter((item) => !item.aunque_excluido);
    const results = visible.length ? (await deps.check(visible.map((item) => toInput(item, false)))).resultados : [];
    batch.forEach((item) => {
      const at = visible.indexOf(item);
      settle(item, at < 0 ? { telefono: item.telefono, estado: 'enviado' } : results[at] || { telefono: item.telefono, estado: 'sin_intentar' });
    });
  };

  /** Avisos que salieron después de la corrida de la mañana (los manda el vigilante a quien había escrito por otra cosa). */
  const syncMorning = async () => {
    const open = (await deps.list('aviso')).mandar.filter((item) => !item.aunque_excluido);
    for (let at = 0; at < open.length; at += 20) {
      const chunk = open.slice(at, at + 20);
      const results = (await deps.check(chunk.map((item) => ({ telefono: item.telefono, texto: item.texto })))).resultados;
      chunk.forEach((item, index) => {
        const result = results[index];
        if (result?.estado !== 'ya_enviado' || !result.hora) return;
        deps.record('aviso', { reparto: item.reparto, clave: item.clave, cliente: label(item) }, 'sent', `enviado después de la corrida, verificado ${result.hora}`, atHour(result.hora));
      });
    }
  };

  if (!dryRun) await deps.pass('empieza');
  try {
    if (kind === 'recordatorio' && !dryRun) await syncMorning();
    const list = await deps.list(kind);
    list.omitidos.forEach((item) => {
      const reason = item.motivo.split(':')[0];
      summary.omitidos[reason] = (summary.omitidos[reason] || 0) + 1;
    });
    summary.revisar = list.revisar.map((item) => ({ cliente: item.cliente, motivo: item.motivo }));

    const batches: RunItem[][] = [];
    list.mandar.forEach((item) => {
      const last = batches[batches.length - 1];
      // Los dos destinatarios de una visita van en el mismo lote.
      const together = last && item.grupo && last[last.length - 1]?.grupo === item.grupo;
      if (last && (last.length < size || together)) last.push(item);
      else batches.push([item]);
    });
    let attempted = 0;
    for (let index = 0; index < batches.length && !summary.cortado; index += 1) {
      if (!dryRun && deps.paused()) summary.cortado = 'pausa';
      else if (deps.now().getTime() >= deadline.getTime()) summary.cortado = 'hora límite';
      else if (attempted + batches[index].length > cap) summary.cortado = 'tope';
      if (summary.cortado) {
        batches.slice(index).flat().forEach((item) => summary.pendientes.push({ cliente: label(item), motivo: 'sin intentar' }));
        break;
      }
      const batch = kind === 'recordatorio' ? await withoutAnsweredGroups(batches[index]) : batches[index];
      attempted += batch.length;
      if (dryRun) await preview(batch);
      else {
        batch.forEach((item) => deps.record(kind, { reparto: item.reparto, clave: item.clave, cliente: label(item) }, 'in_progress', 'programa'));
        await deliver(batch);
        if (summary.cortado) batches.slice(index + 1).flat().forEach((item) => summary.pendientes.push({ cliente: label(item), motivo: 'sin intentar' }));
      }
    }

    // Quien no recibe recordatorio y, si no contestó el aviso, queda Listo sin entrega.
    if (kind === 'recordatorio' && !summary.cortado) {
      for (const skip of list.omitidos.filter((item) => item.accion === 'listo_si_no_contesto')) {
        const answered = skip.desde ? await deps.wroteSince(skip.cliente_id, skip.desde) : 'desconocido';
        if (answered === 'escribio') continue;
        if (answered === 'desconocido') {
          summary.pendientes.push({ cliente: skip.cliente, motivo: 'no pude ver si contestó el aviso: no marqué Listo' });
          continue;
        }
        try {
          if (!dryRun) await deps.markDone(skip.cliente_id);
          summary.listos.push(skip.cliente);
        } catch (error) {
          summary.pendientes.push({ cliente: skip.cliente, motivo: `no pude marcar Listo (${error instanceof Error ? error.message : error})` });
        }
      }
    }
  } finally {
    if (!dryRun) await deps.pass('termina');
  }
  return summary;
};

const few = (names: string[], max = 12): string => (names.length > max ? `${names.slice(0, max).join(', ')} y ${names.length - max} más` : names.join(', '));
const dayText = (isoDate: string): string => `${weekdayOf(isoDate).toLowerCase()} ${Number(isoDate.slice(8))}/${Number(isoDate.slice(5, 7))}`;

/** El resumen de una corrida para Jonathan, en pocas líneas y sin teléfonos. */
export const summaryText = (summary: RunSummary, cap: number): string => {
  const what = summary.tipo === 'aviso' ? 'Avisos' : 'Recordatorios';
  const skipped = Object.entries(summary.omitidos);
  const lines = [`${what} para el ${dayText(summary.fecha)}${summary.prueba ? ' (prueba: no se mandó nada)' : ''}: ${summary.prueba ? 'saldrían' : 'salieron'} ${summary.enviados.length}.`];
  if (skipped.length) lines.push(`Omitidos ${skipped.reduce((sum, [, count]) => sum + count, 0)} (${skipped.map(([reason, count]) => `${reason} ${count}`).join(', ')}).`);
  if (summary.escribieron.length) {
    lines.push(summary.tipo === 'aviso'
      ? `Ya habían escrito ${summary.escribieron.length} (${few(summary.escribieron.map((item) => item.cliente))}): no les mandé, los mira el vigilante.`
      : `Ya habían contestado ${summary.escribieron.length}: sin recordatorio.`);
  }
  if (summary.listos.length) lines.push(`Listo sin entrega por no contestar: ${few(summary.listos)}.`);
  if (summary.inciertos.length) lines.push(`No pude confirmar si le llegó a ${few(summary.inciertos)}: mirá el chat, no lo reintento solo.`);
  if (summary.pendientes.length) {
    const untried = summary.pendientes.filter((item) => item.motivo === 'sin intentar').map((item) => item.cliente);
    const failed = summary.pendientes.filter((item) => item.motivo !== 'sin intentar');
    if (failed.length) lines.push(`Sin mandar ${failed.length}: ${failed.slice(0, 8).map((item) => `${item.cliente} (${item.motivo})`).join('; ')}${failed.length > 8 ? ` y ${failed.length - 8} más` : ''}.`);
    if (untried.length) lines.push(`Sin intentar ${untried.length}: ${few(untried)}.`);
  }
  if (summary.revisar.length) lines.push(`Para que decidas (no les mandé): ${summary.revisar.slice(0, 8).map((item) => `${item.cliente} (${item.motivo})`).join('; ')}${summary.revisar.length > 8 ? ` y ${summary.revisar.length - 8} más` : ''}.`);
  if (summary.cortado === 'pausa') lines.push('Quedó en pausa: sigo cuando saques la pausa.');
  else if (summary.cortado === 'hora límite') lines.push('Corté por la hora límite.');
  else if (summary.cortado === 'tope') lines.push(`Corté al llegar al tope de ${cap} mensajes por corrida.`);
  else if (summary.cortado) lines.push(`Corté antes del final: ${summary.cortado}`);
  return lines.join('\n');
};

export interface TrialComparison {
  fecha: string;
  tipo: NoticeKind;
  programa: number;
  pasada: number;
  coinciden: number;
  solo_programa: string[];
  solo_pasada: string[];
}

/** La prueba de una corrida (sin mandar) contra lo que registró la pasada de siempre. */
export const compareTrial = (
  trial: RunSummary, pass: Record<string, { status?: string; note?: string; client?: string }>,
): TrialComparison => {
  const claveOf = (key: string): string => key.split('|').slice(2).join('|') || key;
  const record = new Map(Object.entries(pass).map(([key, entry]) => [claveOf(key), entry]));
  const ours = new Map(trial.enviados.map((item) => [item.clave, item.cliente]));
  const wrote = new Set(trial.escribieron.map((item) => item.clave));
  const onlyOurs: string[] = [];
  const onlyPass: string[] = [];
  let same = 0;
  ours.forEach((name, clave) => {
    const entry = record.get(clave);
    if (entry?.status === 'sent') same += 1;
    else onlyOurs.push(`${name}: ${entry ? `la pasada lo dejó ${entry.status}${entry.note ? ` (${entry.note})` : ''}` : 'la pasada no lo registró'}`);
  });
  record.forEach((entry, clave) => {
    if (entry.status !== 'sent' || ours.has(clave)) return;
    onlyPass.push(`${entry.client || clave}: ${wrote.has(clave) ? 'había escrito, el programa lo dejaba para el vigilante' : 'no estaba en la lista del programa a esa hora'}`);
  });
  return {
    fecha: trial.fecha, tipo: trial.tipo, programa: ours.size,
    pasada: [...record.values()].filter((entry) => entry.status === 'sent').length,
    coinciden: same, solo_programa: onlyOurs, solo_pasada: onlyPass,
  };
};

export const trialText = (result: TrialComparison): string => {
  const what = result.tipo === 'aviso' ? 'avisos' : 'recordatorios';
  const lines = [`Prueba del programa de ${what} (no mandó nada) para el ${dayText(result.fecha)}: habría mandado ${result.programa} y la pasada mandó ${result.pasada}. Coinciden ${result.coinciden}.`];
  if (result.solo_programa.length) lines.push(`Solo el programa (${result.solo_programa.length}):\n${result.solo_programa.slice(0, 10).map((line) => `• ${line}`).join('\n')}`);
  if (result.solo_pasada.length) lines.push(`Solo la pasada (${result.solo_pasada.length}):\n${result.solo_pasada.slice(0, 10).map((line) => `• ${line}`).join('\n')}`);
  if (!result.solo_programa.length && !result.solo_pasada.length) lines.push('Sin diferencias.');
  return lines.join('\n');
};
