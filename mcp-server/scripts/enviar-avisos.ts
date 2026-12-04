// Manda los avisos de las 9 y los recordatorios de las 18 sin Claude (Jonathan,
// 2/12/2026). Lo lanza el vigilante en cada vuelta dentro del horario; el
// programa sale solo si la corrida de ese día ya terminó o hay otra en curso.
// Hace lo que hacían las pasadas programadas: lista (noticeList), envío por
// WhatsApp del Mac (sendNotices), registro de la skill de avisos y resumen a
// Jonathan por Telegram. Nunca manda por la API.
//
//   node enviar-avisos.cjs --tipo aviso|recordatorio            la corrida de hoy (reparto de mañana)
//   node enviar-avisos.cjs --tipo aviso --probar                 qué haría, sin mandar ni anotar; guarda la prueba en state/comparacion
//   node enviar-avisos.cjs --tipo aviso --comparar-prueba [--avisar]   la prueba contra el registro de la pasada
//   --fecha aaaa-mm-dd   otra fecha de reparto        --tope N   máximo de mensajes (150)
//   --ahora              sin mirar día, horario ni si está activado (una corrida a mano: manda de verdad)
//
// Sin --probar manda de verdad, y solo si existe ~/.rutawater-mcp/avisos-por-programa (lo crea el cambio, con el sí de Jonathan).
// Para frenarlo: crear el archivo ~/.rutawater-mcp/avisos-pausa (sigue al borrarlo, hasta la hora límite).
// Mismas variables que el servidor (GOOGLE_APPLICATION_CREDENTIALS y RUTAWATER_EMAIL o RUTAWATER_UID).
process.env.TZ = process.env.RUTAWATER_TZ || 'America/Montevideo';

import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Client } from '../../src/types';
import { appendAudit } from '../src/audit';
import { getDb, loadConfig } from '../src/config';
import { noticeDir, progressKey, readNoticeRules, readProgress, readSpecialDates, writeProgress } from '../src/noticeFiles';
import { buildNoticeList, NoticeKind } from '../src/noticeList';
import { compareTrial, runNotices, RunList, RunSummary, summaryText, trialText } from '../src/noticeRun';
import { ReadBudget, setReadBudget } from '../src/readBudget';
import { Store } from '../src/store';
import { scheduleTask } from '../src/tasks';
import { notifyJonathan } from '../src/telegram';
import { scheduledPass } from '../src/vigilanteControl';
import { noticePlan } from '../src/specialDates';
import { addDays, todayKey, whatsappOf, whatsappTemplates } from '../src/views';
import { NoticeInput, sendNotices } from '../src/whatsappApi';
import { markDone } from '../src/writes';

const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name);
  return at > -1 ? process.argv[at + 1] : undefined;
};
const has = (name: string) => process.argv.includes(name);

const home = path.join(os.homedir(), '.rutawater-mcp');
const pauseFile = process.env.RUTAWATER_AVISOS_PAUSA || path.join(home, 'avisos-pausa');
const activeFile = process.env.RUTAWATER_AVISOS_ACTIVO || path.join(home, 'avisos-por-programa');
const lockFile = path.join(home, 'enviar-avisos.lock');
const logPath = path.join(home, 'vigilante', 'vigilante.log');
const kind: NoticeKind = arg('--tipo') === 'recordatorio' ? 'recordatorio' : 'aviso';
// Feriados y repartos especiales (4/12/2026): un día sin reparto no manda nada; un reparto
// especial puede mandarse otro día (un domingo), con otro texto y a todos los clientes de un día.
const plan = noticePlan(todayKey(), readSpecialDates(), arg('--fecha'));
const { date, special, noRoute } = plan;
const dryRun = has('--probar');
const cap = Number(arg('--tope')) > 0 ? Number(arg('--tope')) : 150;
const START = kind === 'aviso' ? '09:00' : '18:00';
const DEADLINE = kind === 'aviso' ? '12:00' : '23:00';
const SEND_BUDGET_MS = 15 * 60e3;
const MAX_TRIES = 4;
const COMPARE = path.join(noticeDir(), 'state', 'comparacion');
const statePath = path.join(noticeDir(), 'state', 'programa', `${date}-${kind}.json`);
const trialPath = path.join(COMPARE, `${date}-${kind}.prueba.json`);

interface RunState { intentos?: number; aviso_pausa?: boolean; terminado?: string; resumen?: RunSummary; error?: string; nota?: string }

const readJson = <T>(file: string, fallback: T): T => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};
const saveState = (state: RunState) => {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(state, null, 1));
};
const uyText = (at: Date) => new Date(at.getTime() - 3 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
const log = (line: string) => {
  try {
    fs.appendFileSync(logPath, `${uyText(new Date())} ${kind === 'aviso' ? 'avisos' : 'recordatorios'} por programa: ${line}\n`);
  } catch { /* sin registro no se frena */ }
};
const notify = (text: string) => notifyJonathan(text).then(() => undefined, (error) => log(`no pude avisar por Telegram (${error instanceof Error ? error.message : error})`));

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const compareWithPass = async () => {
  const resultPath = path.join(COMPARE, `${date}-${kind}.prueba.resultado.json`);
  // El vigilante puede pasar dos veces por la misma ventana: se compara una sola vez.
  if (fs.existsSync(resultPath) && !has('--otra-vez')) return;
  const trial = readJson<(RunSummary & { tomada?: string }) | null>(trialPath, null);
  if (!trial) throw new Error(`No hay prueba guardada de ${kind} para el ${date}.`);
  // Solo sirve la prueba sacada el día anterior al reparto y antes de que la pasada empezara a mandar.
  const taken = trial.tomada ? uyText(new Date(trial.tomada)) : '';
  const dayBefore = addDays(date, -1);
  if (taken < `${dayBefore} 00:00` || taken >= `${dayBefore} ${START}`) throw new Error(`La prueba de ${kind} para el ${date} no se sacó antes de la pasada (${taken || 'sin hora'}): no se compara.`);
  const pass = readProgress(date, kind);
  if (!Object.keys(pass).length) throw new Error(`La pasada no dejó registro de ${kind} para el ${date}.`);
  const result = compareTrial(trial, pass);
  fs.writeFileSync(resultPath, JSON.stringify(result, null, 1));
  console.log(JSON.stringify(result, null, 1));
  if (has('--avisar')) {
    await notify(`${trialText(result)}${kind === 'recordatorio' ? '\nSi te parece bien, decime «dale avisos» por acá y desde el próximo día hábil los manda el programa en lugar de Claude.' : ''}`);
  }
};

const main = async () => {
  if (has('--comparar-prueba')) return compareWithPass();
  const today = todayKey();
  const now = new Date();
  const deadline = new Date(`${today}T${DEADLINE}:00-03:00`);
  let state = readJson<RunState>(statePath, {});
  if (!dryRun) {
    if (!has('--ahora')) {
      // Manda de verdad solo cuando Jonathan lo activó (el mismo archivo que mira el vigilante).
      if (!fs.existsSync(activeFile)) {
        console.error(`El envío por programa no está activado (${activeFile}): usá --probar, o --ahora para una corrida a mano.`);
        return undefined;
      }
      if (!plan.sendDay) return undefined;
      if (now.getTime() < new Date(`${today}T${START}:00-03:00`).getTime() || now.getTime() >= deadline.getTime()) return undefined;
    }
    if (state.terminado && !has('--otra-vez')) return undefined;
    if (noRoute) {
      // Mañana no hay reparto: no se manda nada, y se avisa una sola vez, con los avisos.
      saveState({ ...state, terminado: now.toISOString(), nota: `sin reparto: ${noRoute.motivo || 'feriado'}` });
      log(`el ${date} no hay reparto (${noRoute.motivo || 'feriado'}): no se manda nada`);
      if (kind === 'aviso') await notify(`Hoy no mando avisos ni recordatorios: mañana ${date.slice(8, 10)}/${date.slice(5, 7)} no hay reparto (${noRoute.motivo || 'feriado'}).`);
      return undefined;
    }
    const running = Number(readJson<{ pid?: number }>(lockFile, {}).pid);
    if (running && running !== process.pid && alive(running)) return undefined;
    if (fs.existsSync(pauseFile)) {
      if (!state.aviso_pausa) {
        saveState({ ...state, aviso_pausa: true });
        await notify(`Los ${kind === 'aviso' ? 'avisos' : 'recordatorios'} de hoy están en pausa (archivo avisos-pausa). Cuando la saques siguen solos, hasta las ${DEADLINE}.`);
      }
      return undefined;
    }
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, desde: now.toISOString() }));
    state = { ...state, intentos: (state.intentos || 0) + 1 };
    saveState(state);
  }

  const rules = readNoticeRules();
  if (!rules.excepciones.length) throw new Error('El archivo de excepciones de avisos está vacío.');
  const config = await loadConfig();
  setReadBudget(new ReadBudget(config.loadsDir, config.dailyLoads, undefined, config.hourlyDocs));
  const db = getDb();
  const store = new Store(db, config.uid);
  const account = await store.getAccount();
  const allClients = async (): Promise<Client[]> => (await Promise.all(account.routes.map((route) => store.getClients(route)))).flat();

  const list = async (which: NoticeKind): Promise<RunList> => {
    const template = whatsappTemplates(await store.getSettings()).aviso_manana;
    const fresh = readNoticeRules();
    const out: RunList = { mandar: [], omitidos: [], revisar: [] };
    for (const route of account.routes) {
      const partial = buildNoticeList({
        clients: await store.getClients(route), date, kind: which, rules: fresh, template,
        firstPass: readProgress(date, 'aviso'), secondPass: readProgress(date, 'recordatorio'), special,
      });
      out.mandar.push(...partial.mandar.map((item) => ({ ...item, reparto: route.name })));
      out.omitidos.push(...partial.omitidos.map((item) => ({ ...item, reparto: route.name })));
      out.revisar.push(...partial.revisar.map((item) => ({ ...item, reparto: route.name })));
    }
    return out;
  };
  // Sin apretar Enviar: sendNotices mira igual si ya salió, si el cliente escribió o si el chat está excluido.
  const check = (items: NoticeInput[]) => sendNotices(db, items, new Date(), async () => ({ id: 'prueba' }), SEND_BUDGET_MS);

  try {
    const summary = await runNotices({ date, kind, dryRun, cap, deadline: dryRun ? new Date(now.getTime() + 86_400_000) : deadline }, {
      list,
      check,
      send: async (items) => {
        const outcome = await sendNotices(db, items, new Date(), undefined, SEND_BUDGET_MS);
        outcome.resultados.filter((entry) => entry.estado === 'enviado').forEach((sent) => {
          appendAudit(config.auditPath, { tool: 'enviar-avisos', args: { telefono: sent.telefono, tipo: kind, fecha: date }, cliente: sent.cliente || sent.telefono, reparto: '', antes: null, despues: { id: sent.id } });
        });
        return outcome;
      },
      wroteSince: async (clientId, since) => {
        const client = (await allClients()).find((candidate) => candidate.id === clientId);
        const phone = client ? whatsappOf(client) : '';
        if (!phone) return 'desconocido';
        // Un texto que nunca se mandó: solo interesa si escribió desde esa hora.
        const [result] = (await check([{ telefono: phone, texto: `listo-si-no-contesto ${date}`, frenarDesde: new Date(`${since.replace(' ', 'T')}:00-03:00`) }])).resultados;
        return result?.estado === 'escribio' ? 'escribio' : result?.estado === 'enviado' ? 'no' : 'desconocido';
      },
      record: (which, item, status, note, confirmedAt) => {
        writeProgress(date, which, progressKey(item.reparto, item.clave), { client: item.cliente, route: item.reparto, status, note }, new Date(), confirmedAt);
      },
      markDone: async (clientId) => {
        const result = await markDone(db, await store.refreshAccount(), clientId, date, true);
        appendAudit(config.auditPath, { tool: 'enviar-avisos', args: { cliente_id: clientId, fecha: date, sin_entrega: true }, cliente: result.nombre, reparto: result.reparto, antes: result.antes, despues: result.despues });
      },
      notify,
      pass: async (estado) => { await scheduledPass(estado, kind === 'aviso' ? '9 hs' : '18 hs'); },
      sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
      now: () => new Date(),
      paused: () => fs.existsSync(pauseFile),
    });

    const text = summaryText(summary, cap);
    if (dryRun) {
      fs.mkdirSync(COMPARE, { recursive: true });
      fs.writeFileSync(trialPath, JSON.stringify({ ...summary, tomada: new Date().toISOString() }, null, 1));
      console.log(text);
      return undefined;
    }
    log(text.replace(/\n/g, ' '));
    // En pausa no terminó: sigue en otra vuelta, cuando Jonathan saque el archivo.
    if (summary.cortado === 'pausa') {
      saveState({ ...state, aviso_pausa: true, resumen: summary });
      await notify(text);
      return undefined;
    }
    saveState({ ...state, terminado: new Date().toISOString(), resumen: summary });
    await notify(text);

    // Lo que no es mecánico queda para el vigilante, como tarea para ya (la pausa ya se levantó).
    if (kind === 'aviso') {
      const soon = uyText(new Date(Date.now() + 90e3));
      const clients = await allClients();
      const wrote = summary.escribieron.map((item) => clients.find((client) => client.id === item.cliente_id)).filter((client): client is Client => !!client);
      if (wrote.length) {
        scheduleTask(soon.slice(0, 10), soon.slice(11), `Aviso de las 9 para el reparto del ${date}: estos clientes escribieron desde ayer y el programa no les mandó el aviso. Por cada uno mirá qué escribió (respuestas_desde o leer_chat_whatsapp). Si es el pedido o la confirmación de la visita del ${date}, o tiene algo sin atender o una duda abierta con Jonathan, no le mandes el aviso: su mensaje se tramita como siempre. Si lo que escribió no tiene que ver con esa visita y ya está atendido (un gracias de la entrega anterior, un comprobante ya tramitado), mandale el aviso: lista_avisos con tipo «aviso» y fecha ${date}, buscá su mensaje en los lotes por la clave (el id de su ficha) y pasalo a mandar_avisos tal cual, sin frenar_si_escribio_desde. En el aviso a Jonathan decí solo a quiénes les mandaste.`, wrote, `${addDays(today, -1)} 00:00`);
      }
      scheduleTask(soon.slice(0, 10), soon.slice(11), `Cierre de la mañana para el reparto del ${date} (antes lo hacía la pasada de las 9): hacé el punto 0 de «5. Cierre» de references/pasadas-programadas.md: notas de pago viejas de la ruta del ${date}, contactos pendientes y reenvíos a Aquapura. Avisale a Jonathan solo si tocaste algo.`, [], undefined, new Date(Date.now() + 5));
    }
  } catch (error) {
    if (dryRun) throw error;
    const message = error instanceof Error ? error.message : String(error);
    log(`falló (intento ${state.intentos}): ${message}`);
    await scheduledPass('termina').catch(() => undefined);
    const last = (state.intentos || 0) >= MAX_TRIES;
    if (last) saveState({ ...state, terminado: new Date().toISOString(), error: message });
    if (state.intentos === 1 || last) {
      await notify(`Los ${kind === 'aviso' ? 'avisos' : 'recordatorios'} para el ${date} se cortaron por un error (${message.slice(0, 200)}). ${last ? 'Ya no reintento solo: lo que salió está anotado; decime si los mando de nuevo.' : 'Reintento solo en la próxima vuelta; lo que ya salió no se repite.'}`);
    }
  } finally {
    if (!dryRun) fs.rmSync(lockFile, { force: true });
    store.close();
  }
  return undefined;
};

main().then(() => process.exit(0)).catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
