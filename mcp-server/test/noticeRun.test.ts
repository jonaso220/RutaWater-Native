// La corrida de avisos y recordatorios sin Claude: qué manda, qué anota y cuándo frena.
process.env.TZ = 'America/Montevideo';

import fs from 'fs';
import os from 'os';
import path from 'path';

process.env.RUTAWATER_AVISOS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rutawater-avisos-test-'));

// eslint-disable-next-line import/first
import { progressKey, readProgress, writeProgress } from '../src/noticeFiles';
// eslint-disable-next-line import/first
import { compareTrial, RunDeps, RunItem, RunList, runNotices, RunSkip, summaryText, trialText } from '../src/noticeRun';
// eslint-disable-next-line import/first
import type { NoticeInput, NoticeResult } from '../src/whatsappApi';

const DATE = '2026-12-04';
const NOW = new Date('2026-12-03T09:00:00-03:00');
const DEADLINE = new Date('2026-12-03T12:00:00-03:00');

const item = (id: string, extra: Partial<RunItem> = {}): RunItem => ({
  posicion: 1, cliente_id: id, cliente: `Cliente ${id}`, destinatario: `Cliente ${id}`, destinatario_id: id,
  telefono: `5989900000${id}`, texto: 'Aviso', plantilla: 'aviso_manana', clave: id, reparto: 'Reparto 1', ...extra,
});
const skip = (id: string, motivo: string, extra: Partial<RunSkip> = {}): RunSkip => ({
  posicion: 1, cliente_id: id, cliente: `Cliente ${id}`, motivo, reparto: 'Reparto 1', ...extra,
});

type Reply = Partial<NoticeResult> & { estado: NoticeResult['estado'] };

/** Dependencias de mentira: `replies` dice qué devuelve cada envío por teléfono, en orden de llamada. */
const harness = (lists: Partial<Record<'aviso' | 'recordatorio', Partial<RunList>>>, replies: Record<string, Reply[]> = {}, checks: Record<string, Reply> = {}) => {
  let clock = NOW.getTime();
  const calls = {
    sent: [] as NoticeInput[][], checked: [] as NoticeInput[][], records: [] as Array<[string, string, string, string]>,
    notices: [] as string[], pass: [] as string[], done: [] as string[], slept: [] as number[],
  };
  let paused = false;
  const answer = (items: NoticeInput[], source: (phone: string) => Reply) => ({
    resultados: items.map((entry) => ({ telefono: entry.telefono, cliente: entry.cliente, ...source(entry.telefono) })),
  });
  const deps: RunDeps = {
    list: async (kind) => ({ mandar: [], omitidos: [], revisar: [], ...lists[kind] }),
    send: async (items) => {
      calls.sent.push(items);
      return answer(items, (phone) => replies[phone]?.shift() || { estado: 'enviado' });
    },
    check: async (items) => {
      calls.checked.push(items);
      return answer(items, (phone) => checks[phone] || { estado: 'enviado' });
    },
    wroteSince: async (clientId) => (clientId === 'contesto' ? 'escribio' : clientId === 'sin-chat' ? 'desconocido' : 'no'),
    record: (kind, who, status, note) => { calls.records.push([kind, who.clave, status, note]); },
    markDone: async (clientId) => { calls.done.push(clientId); },
    notify: async (text) => { calls.notices.push(text); },
    pass: async (state) => { calls.pass.push(state); },
    sleep: async (ms) => { calls.slept.push(ms); clock += ms; },
    now: () => new Date(clock),
    paused: () => paused,
  };
  return { deps, calls, pause: (value: boolean) => { paused = value; } };
};
const options = (extra: Record<string, unknown> = {}) => ({ date: DATE, kind: 'aviso' as const, dryRun: false, cap: 150, deadline: DEADLINE, ...extra });
const statuses = (records: Array<[string, string, string, string]>) => records.filter(([, , status]) => status !== 'in_progress').map(([, clave, status]) => `${clave}:${status}`);

describe('runNotices: avisos', () => {
  it('manda de a lotes de 7, anota cada uno y avisa al vigilante al empezar y al terminar', async () => {
    const ids = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
    const { deps, calls } = harness({ aviso: { mandar: ids.map((id) => item(id)), omitidos: [skip('x', 'favorito (estrella)'), skip('y', 'excluido: lista permanente')] } });
    const summary = await runNotices(options(), deps);
    expect(calls.sent.map((batch) => batch.length)).toEqual([7, 2]);
    expect(calls.pass).toEqual(['empieza', 'termina']);
    expect(summary.enviados.map((entry) => entry.clave)).toEqual(ids);
    expect(statuses(calls.records)).toEqual(ids.map((id) => `${id}:sent`));
    expect(calls.records.filter(([, , status]) => status === 'in_progress')).toHaveLength(9);
    expect(summary.omitidos).toEqual({ 'favorito (estrella)': 1, excluido: 1 });
    // Una respuesta desde ayer a las 00:00 frena el aviso.
    expect(calls.sent[0][0].frenarDesde).toEqual(new Date('2026-12-02T00:00:00-03:00'));
    expect(summaryText(summary, 150)).toBe('Avisos para el viernes 4/12: salieron 9.\nOmitidos 2 (favorito (estrella) 1, excluido 1).');
  });

  it('a quien escribió desde ayer no le manda, y lo deja anotado para el vigilante', async () => {
    const { deps, calls } = harness({ aviso: { mandar: [item('1'), item('2')] } }, {
      59899000001: [{ estado: 'escribio', mensajes_del_cliente: [{ hora: '2026-12-02 20:14', tipo: 'text', texto: 'dejame 2' }] }],
    });
    const summary = await runNotices(options(), deps);
    expect(summary.escribieron).toEqual([{ cliente_id: '1', cliente: 'Cliente 1', clave: '1', hora: '20:14' }]);
    expect(calls.records).toContainEqual(['aviso', '1', 'skipped', 'escribió desde ayer (20:14): lo mira el vigilante']);
    expect(summary.enviados.map((entry) => entry.clave)).toEqual(['2']);
    expect(summaryText(summary, 150)).toContain('Ya habían escrito 1 (Cliente 1)');
  });

  it('si el Mac no puede, avisa una vez, suelta al vigilante, espera y reintenta solo lo que falta', async () => {
    const locked: Reply = { estado: 'no_enviado', motivo: 'la pantalla del Mac está bloqueada. No salió nada.' };
    const { deps, calls } = harness({ aviso: { mandar: [item('1'), item('2'), item('3')] } }, {
      59899000002: [locked, locked], 59899000003: [{ estado: 'sin_intentar' }, { estado: 'sin_intentar' }],
    });
    const summary = await runNotices(options(), deps);
    expect(calls.sent.map((batch) => batch.map((entry) => entry.telefono.slice(-1)))).toEqual([['1', '2', '3'], ['2', '3'], ['2', '3']]);
    expect(calls.notices).toEqual(['No puedo mandar los avisos: la pantalla del Mac está bloqueada. No salió nada. Reintento cada 10 minutos hasta las 12:00.']);
    expect(calls.slept).toEqual([600_000, 600_000]);
    expect(calls.pass).toEqual(['empieza', 'termina', 'empieza', 'termina', 'empieza', 'termina']);
    expect(summary.enviados).toHaveLength(3);
    expect(summary.cortado).toBeUndefined();
  });

  it('corta en la hora límite y deja pendiente lo que no salió', async () => {
    const locked: Reply = { estado: 'no_enviado', motivo: 'la pantalla del Mac está bloqueada. No salió nada.' };
    const { deps, calls } = harness({ aviso: { mandar: [item('1'), item('2')] } }, { 59899000001: Array(30).fill(locked), 59899000002: Array(30).fill({ estado: 'sin_intentar' }) });
    const summary = await runNotices(options(), deps);
    expect(summary.cortado).toBe('hora límite');
    expect(summary.enviados).toEqual([]);
    expect(statuses(calls.records)).toEqual(['1:pending', '2:pending']);
    // De 9 a 12 con esperas de 10 minutos: la última espera no pasa de la hora límite.
    expect(calls.slept.reduce((sum, ms) => sum + ms, 0)).toBeLessThan(3 * 3600e3);
    expect(calls.pass[calls.pass.length - 1]).toBe('termina');
  });

  it('el error pasajero de WhatsApp se reintenta a los 20 s sin avisar', async () => {
    const { deps, calls } = harness({ aviso: { mandar: [item('1')] } }, {
      59899000001: [{ estado: 'no_enviado', motivo: 'no apretó Enviar (error: -1728 AXFocusedUIElement). No salió nada.' }],
    });
    const summary = await runNotices(options(), deps);
    expect(calls.slept).toEqual([20_000]);
    expect(calls.notices).toEqual([]);
    expect(summary.enviados).toHaveLength(1);
  });

  it('sin foco en el campo de escribir (-1700) también se reintenta a los 20 s sin avisar', async () => {
    const { deps, calls } = harness({ aviso: { mandar: [item('1')] } }, {
      59899000001: [{ estado: 'no_enviado', motivo: 'no apretó Enviar (error -1700: System Events detectó un error: No puede convertirse missing value en el tipo specifier.). No salió nada.' }],
    });
    const summary = await runNotices(options(), deps);
    expect(calls.slept).toEqual([20_000]);
    expect(calls.notices).toEqual([]);
    expect(summary.enviados).toHaveLength(1);
  });

  it('otro borrador en el chat queda pendiente y sigue con los demás', async () => {
    const { deps, calls } = harness({ aviso: { mandar: [item('1'), item('2')] } }, {
      59899000001: [{ estado: 'no_enviado', motivo: 'el borrador no coincide. No salió nada: el chat tiene otro borrador.' }],
    });
    const summary = await runNotices(options(), deps);
    expect(statuses(calls.records)).toEqual(['1:pending', '2:sent']);
    expect(calls.sent).toHaveLength(1);
    expect(summary.pendientes).toEqual([{ cliente: 'Cliente 1', motivo: 'el borrador no coincide. No salió nada: el chat tiene otro borrador.' }]);
  });

  it('un envío incierto se vuelve a mirar al minuto y nunca se aprieta de nuevo', async () => {
    const doubt: Reply = { estado: 'incierto', motivo: 'Apreté Enviar y no apareció enviado.' };
    const { deps, calls } = harness({ aviso: { mandar: [item('1'), item('2'), item('3')] } }, {
      59899000001: [doubt, { estado: 'ya_enviado', hora: '09:01' }],
      59899000002: [{ estado: 'sin_intentar' }, doubt, doubt],
      59899000003: [{ estado: 'sin_intentar' }, { estado: 'sin_intentar' }],
    });
    const summary = await runNotices(options(), deps);
    expect(calls.records).toContainEqual(['aviso', '1', 'sent', 'programa, verificado 09:01']);
    expect(calls.records).toContainEqual(['aviso', '2', 'uncertain', 'Apreté Enviar y no apareció enviado.']);
    expect(summary.inciertos).toEqual(['Cliente 2']);
    expect(summary.enviados.map((entry) => entry.clave)).toEqual(['1', '3']);
    expect(calls.sent.every((batch) => batch.every((entry) => !entry.reintentar))).toBe(true);
    expect(summaryText(summary, 150)).toContain('No pude confirmar si le llegó a Cliente 2');
  });

  it('frena con el tope, con la pausa y con la alerta de envíos sin confirmar', async () => {
    const many = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((id) => item(id));
    const capped = harness({ aviso: { mandar: many } });
    const byCap = await runNotices(options({ cap: 8 }), capped.deps);
    expect(byCap.cortado).toBe('tope');
    expect(byCap.enviados).toHaveLength(7);
    expect(byCap.pendientes).toHaveLength(2);
    expect(summaryText(byCap, 8)).toContain('Corté al llegar al tope de 8 mensajes');

    const paused = harness({ aviso: { mandar: many } });
    paused.pause(true);
    const byPause = await runNotices(options(), paused.deps);
    expect(byPause.cortado).toBe('pausa');
    expect(paused.calls.sent).toEqual([]);
    expect(paused.calls.pass).toEqual([]);

    const alert = harness({ aviso: { mandar: many } });
    alert.deps.send = async (items) => ({
      resultados: items.map((entry, index) => ({ telefono: entry.telefono, estado: index ? 'sin_intentar' as const : 'enviado' as const })),
      alerta: 'Hoy hay 2 envíos sin confirmar.',
    });
    const byAlert = await runNotices(options(), alert.deps);
    expect(byAlert.cortado).toBe('Hoy hay 2 envíos sin confirmar.');
    expect(byAlert.enviados).toHaveLength(1);
    expect(byAlert.pendientes).toHaveLength(8);
    expect(alert.calls.pass).toEqual(['empieza', 'termina']);
  });

  it('en prueba no manda, no anota ni frena al vigilante, y dice qué haría', async () => {
    const { deps, calls } = harness({
      aviso: { mandar: [item('1'), item('2'), item('3', { aunque_excluido: true })], revisar: [skip('r', 'no tiene WhatsApp en la ficha')] },
    }, {}, { 59899000002: { estado: 'escribio' } });
    const summary = await runNotices(options({ dryRun: true }), deps);
    expect(calls.sent).toEqual([]);
    expect(calls.records).toEqual([]);
    expect(calls.pass).toEqual([]);
    // El chat excluido que igual recibe aviso no se mira: una prueba no puede dejarlo anotado como enviado.
    expect(calls.checked.flat().map((entry) => entry.telefono.slice(-1))).toEqual(['1', '2']);
    expect(calls.checked.flat().every((entry) => !entry.aunqueExcluido)).toBe(true);
    expect(summary.enviados.map((entry) => entry.clave)).toEqual(['1', '3']);
    expect(summary.escribieron.map((entry) => entry.clave)).toEqual(['2']);
    expect(summaryText(summary, 150)).toContain('(prueba: no se mandó nada): saldrían 2.');
    expect(summaryText(summary, 150)).toContain('Para que decidas (no les mandé): Cliente r (no tiene WhatsApp en la ficha).');
  });
});

describe('runNotices: recordatorios', () => {
  const reminder = (id: string, extra: Partial<RunItem> = {}) => item(id, { plantilla: 'recordatorio', texto: 'Recordatorio', frenar_si_escribio_desde: '2026-12-03 09:12', ...extra });

  it('usa la hora del aviso de cada uno y anota «ya respondió»', async () => {
    const { deps, calls } = harness({ recordatorio: { mandar: [reminder('1'), reminder('2')] } }, {
      59899000002: [{ estado: 'escribio', mensajes_del_cliente: [{ hora: '2026-12-03 10:05', tipo: 'text', texto: 'sí' }] }],
    });
    const summary = await runNotices(options({ kind: 'recordatorio', deadline: new Date('2026-12-03T23:00:00-03:00') }), deps);
    expect(calls.sent[0][0].frenarDesde).toEqual(new Date('2026-12-03T09:12:00-03:00'));
    expect(calls.records).toContainEqual(['recordatorio', '2', 'skipped', 'ya respondió 10:05: lo toma el vigilante']);
    expect(summaryText(summary, 150)).toBe('Recordatorios para el viernes 4/12: salieron 1.\nYa habían contestado 1: sin recordatorio.');
  });

  it('con dos destinatarios de una visita, si uno contestó no le recuerda a ninguno', async () => {
    const pair = [reminder('1', { clave: '1::dest:uno', destinatario: 'Uno', grupo: '1', telefono: '59899000011' }), reminder('1', { clave: '1::dest:dos', destinatario: 'Dos', grupo: '1', telefono: '59899000012' })];
    const { deps, calls } = harness({ recordatorio: { mandar: [...pair, reminder('3')] } }, {}, { 59899000012: { estado: 'escribio' } });
    const summary = await runNotices(options({ kind: 'recordatorio' }), deps);
    expect(calls.sent.flat().map((entry) => entry.telefono)).toEqual(['59899000003']);
    expect(statuses(calls.records)).toEqual(['1::dest:uno:skipped', '1::dest:dos:skipped', '3:sent']);
    expect(summary.escribieron.map((entry) => entry.cliente)).toEqual(['Cliente 1 (a Uno)', 'Cliente 1 (a Dos)']);
  });

  it('marca Listo sin entrega a quien lo tiene acordado y no contestó el aviso', async () => {
    const silent = (id: string) => skip(id, 'Listo si no contestó', { accion: 'listo_si_no_contesto', desde: '2026-12-03 09:12' });
    const { deps, calls } = harness({ recordatorio: { omitidos: [silent('callado'), silent('contesto'), silent('sin-chat'), skip('z', 'favorito (estrella)')] } });
    const summary = await runNotices(options({ kind: 'recordatorio' }), deps);
    expect(calls.done).toEqual(['callado']);
    expect(summary.listos).toEqual(['Cliente callado']);
    expect(summary.pendientes).toEqual([{ cliente: 'Cliente sin-chat', motivo: 'no pude ver si contestó el aviso: no marqué Listo' }]);

    const trial = harness({ recordatorio: { omitidos: [silent('callado')] } });
    await runNotices(options({ kind: 'recordatorio', dryRun: true }), trial.deps);
    expect(trial.calls.done).toEqual([]);
  });

  it('antes de armar la lista anota los avisos que salieron después de la corrida de la mañana', async () => {
    const { deps, calls } = harness({ aviso: { mandar: [item('1'), item('2')] }, recordatorio: {} }, {}, { 59899000001: { estado: 'ya_enviado', hora: '10:40' } });
    await runNotices(options({ kind: 'recordatorio' }), deps);
    expect(calls.records).toEqual([['aviso', '1', 'sent', 'enviado después de la corrida, verificado 10:40']]);
    expect(calls.checked[0].every((entry) => entry.frenarDesde === undefined)).toBe(true);
    expect(calls.sent).toEqual([]);
  });
});

describe('registro de avisos', () => {
  it('escribe con el formato de la skill y no pisa lo que ya figura enviado', () => {
    const key = progressKey('Reparto 1', 'abc');
    expect(key).toBe('reparto 1|reparto 1|abc');
    writeProgress(DATE, 'aviso', key, { client: 'Cliente abc', route: 'Reparto 1', status: 'in_progress', note: 'programa' }, NOW);
    writeProgress(DATE, 'aviso', key, { client: 'Cliente abc', route: 'Reparto 1', status: 'sent', note: 'programa, verificado 09:00' }, NOW);
    writeProgress(DATE, 'aviso', key, { client: 'Cliente abc', route: 'Reparto 1', status: 'pending', note: 'otra cosa' }, NOW);
    expect(readProgress(DATE, 'aviso')).toEqual({
      [key]: { client: 'Cliente abc', route: 'reparto 1', status: 'sent', updated_at: '2026-12-03T09:00:00-03:00', note: 'programa, verificado 09:00', confirmed_at: '2026-12-03T09:00:00-03:00' },
    });
    const file = JSON.parse(fs.readFileSync(path.join(process.env.RUTAWATER_AVISOS_DIR!, 'state', `${DATE}.json`), 'utf8'));
    expect(file).toEqual(expect.objectContaining({ schema_version: 1, delivery_date: DATE, timezone: 'America/Montevideo', updated_at: '2026-12-03T09:00:00-03:00' }));
    // Los recordatorios van en su carpeta.
    writeProgress(DATE, 'recordatorio', key, { client: 'Cliente abc', route: 'Reparto 1', status: 'skipped', note: 'ya respondió' }, NOW);
    expect(readProgress(DATE, 'recordatorio')[key].status).toBe('skipped');
  });
});

describe('prueba contra la pasada', () => {
  it('cuenta coincidencias y explica cada diferencia', () => {
    const who = (id: string) => ({ cliente_id: id, cliente: `Cliente ${id}`, clave: id });
    const trial = { fecha: DATE, tipo: 'aviso' as const, prueba: true, enviados: [who('1'), who('2'), who('3')], escribieron: [who('4')], omitidos: {}, pendientes: [], inciertos: [], listos: [], revisar: [] };
    const result = compareTrial(trial, {
      'reparto 1|reparto 1|1': { status: 'sent' },
      'reparto 1|reparto 1|2': { status: 'skipped', note: 'ya hizo el pedido', client: 'Cliente 2' },
      'reparto 1|reparto 1|4': { status: 'sent', client: 'Cliente 4' },
      'reparto 1|reparto 1|5': { status: 'sent', client: 'Cliente 5' },
    });
    expect(result).toEqual(expect.objectContaining({ programa: 3, pasada: 3, coinciden: 1 }));
    expect(result.solo_programa).toEqual(['Cliente 2: la pasada lo dejó skipped (ya hizo el pedido)', 'Cliente 3: la pasada no lo registró']);
    expect(result.solo_pasada).toEqual(['Cliente 4: había escrito, el programa lo dejaba para el vigilante', 'Cliente 5: no estaba en la lista del programa a esa hora']);
    expect(trialText(result)).toContain('habría mandado 3 y la pasada mandó 3. Coinciden 1.');
    expect(trialText(compareTrial({ ...trial, enviados: [who('1')], escribieron: [] }, { 'reparto 1|reparto 1|1': { status: 'sent' } }))).toContain('Sin diferencias.');
  });
});
