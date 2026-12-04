// Feriados y repartos especiales (Jonathan, 4/12/2026). Lo corre el vigilante
// en cada vuelta, sin Claude, y lee ~/.codex/skills/next-day-delivery-preparation/fechas-especiales.json:
//
//  - sin_reparto: días en que no se sale. Una vez por día, las fichas con agenda
//    fija cuya próxima visita cae ahí pasan a la fecha indicada (pasar_a).
//  - especiales con orden_como: a las horas de orden_horas, los pedidos de una
//    vez de ese reparto quedan al final de la lista, en el orden del otro día.
//
//   node fechas-especiales.cjs            lo que toque ahora
//   node fechas-especiales.cjs --probar   muestra qué haría, sin cambiar nada
//   node fechas-especiales.cjs --calendario aaaa-mm-dd aaaa-mm-dd   qué hace el envío de avisos cada día de ese tramo (no lee ni cambia nada de RutaWater)
//
// Mismas variables que el servidor (GOOGLE_APPLICATION_CREDENTIALS y RUTAWATER_EMAIL o RUTAWATER_UID).
process.env.TZ = process.env.RUTAWATER_TZ || 'America/Montevideo';

import fs from 'fs';
import os from 'os';
import path from 'path';
import { appendAudit } from '../src/audit';
import { getDb, loadConfig } from '../src/config';
import { readSpecialDates } from '../src/noticeFiles';
import { ReadBudget, setReadBudget } from '../src/readBudget';
import { holidayMoves, noticePlan, specialOrder } from '../src/specialDates';
import { Store } from '../src/store';
import { notifyJonathan } from '../src/telegram';
import { addDays, todayKey, weekdayOf } from '../src/views';
import { changePosition, rescheduleClient } from '../src/writes';

const home = path.join(os.homedir(), '.rutawater-mcp');
const statePath = process.env.RUTAWATER_FECHAS_ESTADO || path.join(home, 'fechas-especiales-estado.json');
const logPath = path.join(home, 'vigilante', 'vigilante.log');
const dryRun = process.argv.includes('--probar');
const MAX_MOVES = 150;

interface State { feriados_dia?: string; saltados?: string[]; ordenes?: Record<string, string> }
const readState = (): State => {
  try {
    return JSON.parse(fs.readFileSync(statePath, 'utf8'));
  } catch {
    return {};
  }
};
const uyNow = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
const log = (line: string) => {
  try {
    fs.appendFileSync(logPath, `${uyNow()} fechas especiales: ${line}\n`);
  } catch { /* sin registro no se frena */ }
};
const short = (iso: string) => `${Number(iso.slice(8, 10))}/${Number(iso.slice(5, 7))}`;
const pause = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });

/** Día por día, lo que hace enviar-avisos.cjs con las fechas especiales cargadas. */
const calendar = (from: string, to: string): string[] => {
  const dates = readSpecialDates();
  const lines: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) {
    const { date, special, noRoute, sendDay } = noticePlan(day, dates);
    // El vigilante lanza el programa de lunes a viernes y el día de un envío especial.
    const launched = !['Sábado', 'Domingo'].includes(weekdayOf(day)) || dates.especiales.some((entry) => entry.enviar_el === day);
    const what = !launched || !sendDay ? 'no manda nada'
      : noRoute ? `no manda nada: el ${short(date)} no hay reparto (${noRoute.motivo || 'feriado'}); avisa a Jonathan`
        : `avisos 9 hs y recordatorios 18 hs para el ${weekdayOf(date).toLowerCase()} ${short(date)}${special
          ? ` — ESPECIAL: ${special.todos_los_del_dia ? `a todos los del ${String(special.dia).toLowerCase()}` : `texto de feriados a los del ${String(special.dia).toLowerCase()}`}${special.sin_exclusiones ? ', sin excluidos' : ''}` : ''}`;
    lines.push(`${weekdayOf(day).slice(0, 3)} ${short(day)}: ${what}`);
  }
  return lines;
};

const main = async () => {
  const at = process.argv.indexOf('--calendario');
  if (at > -1) { console.log(calendar(process.argv[at + 1] || todayKey(), process.argv[at + 2] || addDays(todayKey(), 40)).join('\n')); return; }
  const dates = readSpecialDates();
  const today = todayKey();
  const now = uyNow();
  const state = readState();
  const holidays = dates.sin_reparto.filter((entry) => entry.pasar_a > today);
  const holidayDue = holidays.length > 0 && (dryRun || (state.feriados_dia !== today && now.slice(11) >= '06:00'));
  const orders = dates.especiales.filter((entry) => entry.orden_como && entry.reparto >= today).map((entry) => ({
    entry,
    // Las horas vencidas y sin hacer de ese reparto (en prueba, siempre).
    hours: (entry.orden_horas || []).filter((hour) => dryRun || (hour <= now && !state.ordenes?.[`${entry.reparto}|${hour}`])),
  })).filter((item) => dryRun || item.hours.length);
  if (!holidayDue && !orders.length) return;

  const config = await loadConfig();
  setReadBudget(new ReadBudget(config.loadsDir, config.dailyLoads, undefined, config.hourlyDocs));
  const db = getDb();
  const store = new Store(db, config.uid);
  const account = await store.getAccount();
  const report: Record<string, unknown> = {};
  const lines: string[] = [];
  try {
    for (const route of account.routes) {
      if (holidayDue) {
        const { moves, skipped } = holidayMoves(await store.getClients(route), holidays, today);
        const moved: string[] = [];
        const failed: string[] = [];
        for (const move of moves.slice(0, MAX_MOVES)) {
          if (dryRun) { moved.push(`${move.client.name} (${short(move.de)} → ${short(move.a)})`); continue; }
          try {
            const result = await rescheduleClient(db, account, await store.getClients(route), move.client.id, move.a);
            if (result.cambiado) {
              appendAudit(config.auditPath, { tool: 'cambiar_fecha', origen: 'vigilante: día sin reparto', args: { cliente_id: move.client.id, fecha: move.a }, cliente: result.nombre, reparto: result.reparto, antes: result.antes, despues: result.despues });
              moved.push(move.client.name);
            }
          } catch (error) {
            failed.push(`${move.client.name}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        const fresh = skipped.filter((item) => !(state.saltados || []).includes(item.client.id));
        if (moved.length || failed.length || fresh.length || dryRun) {
          report[`feriados (${route.name})`] = { pasan: moved, no_pude: failed, a_mano: skipped.map((item) => `${item.client.name}: ${item.motivo}`) };
        }
        if (!dryRun) {
          if (moved.length) lines.push(`Por los feriados pasé la próxima visita de ${moved.length} cliente${moved.length === 1 ? '' : 's'} al ${[...new Set(moves.map((move) => short(move.a)))].join(' o ')}: ${moved.slice(0, 12).join(', ')}${moved.length > 12 ? ` y ${moved.length - 12} más` : ''}.`);
          if (failed.length) lines.push(`No pude pasar a: ${failed.slice(0, 6).join('; ')}.`);
          if (fresh.length) lines.push(`Estos van más de un día y la fecha se cambia desde la app: ${fresh.map((item) => item.client.name).join(', ')}.`);
          state.saltados = [...new Set([...(state.saltados || []), ...fresh.map((item) => item.client.id)])];
        }
      }
      for (const { entry, hours } of orders) {
        let moves = 0;
        let stuck = '';
        let total = 0;
        for (;;) {
          const { actual, buscado } = specialOrder(await store.getClients(route), entry.reparto, entry.orden_como!);
          total = buscado.filter((client) => client.freq === 'once' && client.specificDate === entry.reparto).length;
          const at = actual.findIndex((client, index) => client.id !== buscado[index].id);
          if (at === -1) break;
          if (dryRun) { moves = actual.filter((client, index) => client.id !== buscado[index].id).length; break; }
          if (moves >= MAX_MOVES) { stuck = 'llegué al tope de movimientos'; break; }
          const target = buscado[at];
          try {
            const result = await changePosition(db, account, await store.getClients(route), target.id, entry.reparto, at + 1);
            appendAudit(config.auditPath, { tool: 'cambiar_posicion', origen: `vigilante: reparto especial como ${entry.orden_como}`, args: { cliente_id: target.id, fecha: entry.reparto, posicion: at + 1 }, cliente: result.nombre, reparto: result.reparto, antes: result.antes, despues: result.despues });
          } catch (error) {
            stuck = error instanceof Error ? error.message : String(error);
            break;
          }
          moves += 1;
          // El paso siguiente se calcula sobre la lista: esperar a verlo reflejado.
          let seen = false;
          for (let attempt = 0; attempt < 12 && !seen; attempt += 1) {
            await pause(1000);
            seen = specialOrder(await store.getClients(route), entry.reparto, entry.orden_como!).actual[at]?.id === target.id;
          }
          if (!seen) { stuck = 'el cambio no se reflejó en la lista'; break; }
        }
        if (total || dryRun) report[`orden del ${entry.reparto} (${route.name})`] = { pedidos_de_una_vez: total, [dryRun ? 'fuera_de_lugar' : 'movidos']: moves, ...(stuck ? { cortado: stuck } : {}) };
        if (!dryRun) {
          if (!stuck) hours.forEach((hour) => { state.ordenes = { ...(state.ordenes || {}), [`${entry.reparto}|${hour}`]: now }; });
          if (moves || stuck) lines.push(`Reparto del ${short(entry.reparto)}: ${total} pedido${total === 1 ? '' : 's'} de una vez, ordenados como el ${entry.orden_como!.toLowerCase()} (${moves} movido${moves === 1 ? '' : 's'})${stuck ? `. Se cortó: ${stuck}` : ''}.`);
        }
      }
    }
  } finally {
    store.close();
  }
  if (dryRun) { console.log(JSON.stringify(report, null, 1)); return; }
  if (holidayDue) state.feriados_dia = today;
  fs.writeFileSync(statePath, JSON.stringify(state, null, 1));
  if (lines.length) {
    log(lines.join(' '));
    await notifyJonathan(lines.join('\n')).catch((error) => log(`no pude avisar por Telegram (${error instanceof Error ? error.message : error})`));
  }
};

main().then(() => process.exit(0)).catch((error) => {
  log(`error — ${error instanceof Error ? error.message : String(error)}`);
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
