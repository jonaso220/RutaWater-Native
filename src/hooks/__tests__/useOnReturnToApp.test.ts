export {};

type Listener = (state: string) => void;
let mockListeners: Listener[] = [];
const mockRemove = jest.fn(() => { mockListeners = []; });

jest.mock('react-native', () => ({
  AppState: {
    addEventListener: jest.fn((_: string, fn: Listener) => {
      mockListeners.push(fn);
      return { remove: mockRemove };
    }),
  },
}));

const React = require('react');
const { create, act } = require('react-test-renderer');
const { useOnReturnToApp } = require('../useOnReturnToApp');

const Probe = ({ enabled, onReturn }: { enabled: boolean; onReturn: () => void }) => {
  useOnReturnToApp(enabled, onReturn, 600);
  return null;
};
const probe = (enabled: boolean, onReturn: () => void) => React.createElement(Probe, { enabled, onReturn });

const emit = (state: string) => act(() => { mockListeners.forEach((fn) => fn(state)); });
const wait = (ms: number) => act(() => { jest.advanceTimersByTime(ms); });

beforeEach(() => {
  jest.useFakeTimers();
  mockListeners = [];
  mockRemove.mockClear();
});

afterEach(() => {
  jest.useRealTimers();
});

test('avisa cada vez que se vuelve después de salir de la app', () => {
  const onReturn = jest.fn();
  act(() => { create(probe(true, onReturn)); });

  emit('inactive'); emit('background'); emit('active');
  expect(onReturn).not.toHaveBeenCalled();
  wait(600);
  expect(onReturn).toHaveBeenCalledTimes(1);

  emit('background'); emit('active'); wait(600);
  expect(onReturn).toHaveBeenCalledTimes(2);
});

test('no cuenta un diálogo del sistema ni un «active» sin haber salido', () => {
  const onReturn = jest.fn();
  act(() => { create(probe(true, onReturn)); });

  emit('active'); emit('inactive'); emit('active'); wait(1000);
  expect(onReturn).not.toHaveBeenCalled();
});

test('no escucha apagado y deja de escuchar al apagarse', () => {
  const onReturn = jest.fn();
  let renderer: any;
  act(() => { renderer = create(probe(false, onReturn)); });
  expect(mockListeners).toHaveLength(0);

  act(() => { renderer.update(probe(true, onReturn)); });
  emit('background'); emit('active');
  act(() => { renderer.update(probe(false, onReturn)); });
  wait(1000);
  expect(mockRemove).toHaveBeenCalled();
  expect(onReturn).not.toHaveBeenCalled();
});
