import { describe, expect, it } from 'vitest';
import * as xstate from 'xstate';
import * as xstateV6 from 'xstate-v6';
import { fromMermaidState, toMermaidState } from '../src/formats/mermaid/state';
import { fromMachine, toMachineJSON } from '../src/xstate';

const { createActor, createAsyncLogic, createMachine, machineFromJSON } =
  xstateV6 as any;

const fromText = (text: string) =>
  toMachineJSON(fromMermaidState(`stateDiagram-v2\n${text}`));
const toText = (machine: Parameters<typeof fromMachine>[0]) =>
  toMermaidState(fromMachine(machine));

/** State values after the start and after each event. */
const getValues = (machine: any, events: string[] = []) => {
  const actor = createActor(machine).start();
  return [
    actor.getSnapshot().value,
    ...events.map((type) => {
      actor.send({ type });
      return actor.getSnapshot().value;
    }),
  ];
};

const checkout = {
  initial: 'cart',
  states: {
    cart: { on: { CHECKOUT: { target: 'begin' } } },
    begin: {
      type: 'fork',
      target: ['checkout.payment.card', 'checkout.stock.checking'],
    },
    checkout: {
      type: 'parallel',
      states: {
        payment: {
          initial: 'choosing',
          states: {
            choosing: { on: { CARD: { target: 'card' } } },
            card: { on: { PAID: { target: 'paid' } } },
            paid: {
              on: { REFUND: { target: 'card' } },
              always: { target: '#ready' },
            },
          },
        },
        stock: {
          initial: 'checking',
          states: { checking: { on: { RESERVED: { target: '#ready' } } } },
        },
      },
    },
    ready: { id: 'ready', type: 'join', target: 'shipping' },
    shipping: { type: 'final' },
  },
};

describe('fromMachine()', () => {
  it('draws forks, joins and regions', () => {
    expect(toText(checkout)).toMatchInlineSnapshot(`
      "stateDiagram-v2
          state begin <<fork>>
          state checkout {
              state payment {
                  [*] --> choosing
                  choosing --> card : CARD
                  card --> paid : PAID
                  paid --> card : REFUND
              }
              --
              state stock {
                  [*] --> checking
              }
          }
          state ready <<join>>
          [*] --> cart
          cart --> begin : CHECKOUT
          begin --> card
          begin --> checking
          ready --> shipping
          shipping --> [*]
          paid --> ready
          checking --> ready : RESERVED"
    `);
  });

  it('draws XState v5 and v6 machines and their configs the same', () => {
    const config = {
      id: 'light',
      initial: 'green',
      states: {
        green: { after: { 1000: { target: 'red' } } },
        red: { on: { RESET: { target: 'green' } }, type: 'atomic' },
      },
    };
    const text = toText(config);
    expect(text).toContain('green --> red : after 1000ms');
    expect(toText(xstate.createMachine(config as any))).toBe(text);
    expect(toText(createMachine(config))).toBe(text);
  });

  it('labels guards, actions and invoked actors', () => {
    const text = toText({
      initial: 'a',
      states: {
        a: {
          on: { GO: { target: 'b', guard: 'isReady', actions: ['save'] } },
          invoke: { src: 'load', onError: { target: 'c' } },
        },
        b: {
          initial: 'inner',
          states: { inner: {} },
          always: { target: 'c', guard: { type: 'isLate' } },
          onDone: 'c',
        },
        c: {},
      },
    });
    expect(text).toContain('a --> b : GO [isReady] / save');
    expect(text).toContain('a --> c : onError(load)');
    expect(text).toContain('b --> c : always [isLate]');
    expect(text).toContain('b --> c : onDone');
  });

  it('notes what only code decides', () => {
    const [node] = fromMachine(
      createMachine({
        initial: 'a',
        states: {
          a: { on: { GO: () => ({ target: 'b' }) }, invoke: { src: 'load' } },
          b: {},
        },
      }),
    ).nodes;
    expect(node.data.notes?.map(({ text }) => text)).toEqual([
      'GO: the target is chosen in code',
      'Invokes load',
    ]);
  });

  it('gives states with the same key or a reserved key an id of their own', () => {
    const json = {
      initial: 'a',
      states: {
        a: { initial: 'idle', states: { idle: {} } },
        b: { initial: 'idle', states: { idle: {} } },
        end: { on: { 'user.*': { target: 'a' } } },
      },
    };
    const text = toText(json);
    expect(text).toContain('state "idle" as a_idle');
    expect(text).toContain('state "idle" as b_idle');
    expect(text).toContain('state "end" as _end');
    expect(Object.keys(toMachineJSON(fromMermaidState(text)).states!)).toEqual(
      expect.arrayContaining(['a', 'b', 'end']),
    );
  });

  it('draws a transition to several regions as a fork', () => {
    const graph = fromMachine({
      initial: 'a',
      states: {
        a: { on: { GO: { target: ['p.l.two', 'p.r.two'] } } },
        p: {
          type: 'parallel',
          states: {
            l: { initial: 'one', states: { one: {}, two: {} } },
            r: { initial: 'one', states: { one: {}, two: {} } },
          },
        },
      },
    });
    expect(graph.nodes.find((node) => node.id === 'a_fork')?.data.stateType).toBe(
      'fork',
    );
    expect(
      graph.edges
        .filter((edge) => edge.sourceId === 'a_fork')
        .map((edge) => edge.targetId),
    ).toEqual(['p_l_two', 'p_r_two']);
  });

  it('puts a machine with transitions or regions of its own in a state', () => {
    const graph = fromMachine({
      id: 'app',
      initial: 'a',
      on: { RESET: { target: '.a' } },
      states: { a: {} },
    } as any);
    expect(graph.initialNodeId).toBe('app');
    expect(toMermaidState(graph)).toContain('app --> a : RESET');
  });

  it('throws for a target that does not exist', () => {
    expect(() =>
      fromMachine({ initial: 'a', states: { a: { always: 'nope' } } }),
    ).toThrow('Machine state "a" targets "nope", which does not exist');
  });

  it('handles deep machines without recursion', () => {
    let config: any = {};
    for (let i = 0; i < 5000; i++) {
      config = { initial: 's', states: { s: config } };
    }
    const graph = fromMachine(config);
    expect(graph.nodes.filter((node) => !node.data.isStart)).toHaveLength(5000);
  });
});

describe('toMachineJSON()', () => {
  it('reads back the machine it drew', () => {
    const text = toText(checkout);
    const json = toMachineJSON(fromMermaidState(text));
    expect(json).toMatchObject({
      initial: 'cart',
      states: {
        begin: { type: 'fork', target: ['#card', '#checking'] },
        checkout: {
          type: 'parallel',
          states: {
            payment: {
              initial: 'choosing',
              states: {
                paid: {
                  on: { REFUND: { target: 'card' } },
                  always: { target: '#ready' },
                },
              },
            },
            stock: { initial: 'checking' },
          },
        },
        ready: { id: 'ready', type: 'join', target: 'shipping' },
        shipping: { type: 'final' },
      },
    });
    expect(toText(json).split('\n').sort()).toEqual(text.split('\n').sort());
  });

  // The fork and join example of the Mermaid docs, which draws no regions.
  it('finds the regions between a fork and a join', () => {
    const json = fromText(`
      state fork_state <<fork>>
      [*] --> fork_state
      fork_state --> State2
      fork_state --> State3
      state join_state <<join>>
      State2 --> join_state
      State3 --> join_state
      join_state --> State4
      State4 --> [*]`);
    expect(json.states).toMatchObject({
      fork_state: { type: 'fork', target: ['#State2', '#State3'] },
      fork_state_regions: {
        type: 'parallel',
        states: {
          fork_state_regions_0: { initial: 'State2' },
          fork_state_regions_1: { initial: 'State3' },
        },
      },
      join_state: { type: 'join', target: 'State4' },
      State4: { type: 'final' },
    });
  });

  it('throws when a fork enters no regions', () => {
    expect(() =>
      fromText(`
        state f <<fork>>
        [*] --> f
        f --> a
        f --> b`),
    ).toThrow('Cannot find the parallel regions that fork "f" enters');
  });

  it('leads from a choice to a join through a state', () => {
    const json = fromText(`
      state c <<choice>>
      state j <<join>>
      state P {
        a --> c : CHECK
        c --> j : ok
        c --> a
        --
        [*] --> b
        b --> j : B
      }
      j --> done`);
    expect(json.states!.P.states!.P_region_0.states).toMatchObject({
      c: {
        type: 'choice',
        choice: [{ when: { type: 'ok' }, target: 'c_to_j' }, { target: 'a' }],
      },
      c_to_j: { always: { target: '#j' } },
    });
    // The diagram mentions the join in a region. XState needs it beside `P`.
    expect(json.states!.j).toMatchObject({ type: 'join', target: 'done' });
  });

  it('runs regions', () => {
    const machine = machineFromJSON(
      fromText(`
        [*] --> Active
        state Active {
          [*] --> NumOff
          NumOff --> NumOn : NUM
          --
          [*] --> CapsOff
          CapsOff --> CapsOn : CAPS
        }
        Active --> Active : RESET`),
    );
    const off = { Active: { Active_region_0: 'NumOff', Active_region_1: 'CapsOff' } };
    expect(getValues(machine, ['CAPS', 'RESET'])).toEqual([
      off,
      { Active: { Active_region_0: 'NumOff', Active_region_1: 'CapsOn' } },
      off,
    ]);
  });

  it('takes an unlabeled transition when a composite state is done', () => {
    const machine = machineFromJSON(
      fromText(`
        [*] --> First
        First --> Second
        state First {
          [*] --> step
          step --> [*] : GO
        }`),
    );
    expect(getValues(machine, ['GO'])).toEqual([{ First: 'step' }, 'Second']);
  });

  it('takes choices with named guards', () => {
    const json = fromText(`
      state if_state <<choice>>
      [*] --> if_state
      if_state --> Other
      if_state --> Negative : n < 0`);
    for (const isNegative of [true, false]) {
      const machine = machineFromJSON(json, {
        guards: { 'n < 0': () => isNegative },
      });
      expect(getValues(machine)).toEqual([isNegative ? 'Negative' : 'Other']);
    }
  });

  it('reads delays, guards, actions and invoked actors from labels', () => {
    const json = fromText(`
      [*] --> a
      a --> b : after 2s
      a --> b : GO [isReady] / save, log
      a --> b : onDone(load)`);
    expect(json.states!.a).toEqual({
      after: { 2000: { target: 'b' } },
      on: {
        GO: {
          target: 'b',
          guard: { type: 'isReady' },
          actions: [{ type: 'save' }, { type: 'log' }],
        },
      },
      invoke: [{ src: 'load', onDone: { target: 'b' } }],
    });
    expect(() =>
      machineFromJSON(json, {
        actors: { load: createAsyncLogic({ run: async () => 1 }) },
        guards: { isReady: () => true },
        actions: { save: () => {}, log: () => {} },
      }),
    ).not.toThrow();
  });

  it('keeps history states', () => {
    const json = {
      initial: 'a',
      states: {
        a: { on: { BACK: { target: 'b.hist' } } },
        b: {
          initial: 'one',
          states: {
            one: {},
            hist: { type: 'history', history: 'deep', target: 'one' },
          },
        },
      },
    };
    expect(fromText(toText(json).split('\n').slice(1).join('\n'))).toMatchObject({
      states: { b: { states: { hist: { ...json.states.b.states.hist } } } },
    });
  });

  it('rejects diagrams that no machine can represent', () => {
    expect(() =>
      fromText(`
        state c <<choice>>
        [*] --> c
        c --> a
        c --> b`),
    ).toThrow('Choice "c" has 2 branches without a condition');
    expect(() =>
      fromText(`
        state j <<join>>
        [*] --> a
        a --> j
        b --> j`),
    ).toThrow('Join "j" must lead to one state');
  });
});

describe('machines that were converted to Mermaid and back', () => {
  /** Runs the JSON as written and after conversion, which must match. */
  const getRuns = (json: any, events: any[], sources: any = {}) =>
    [json, toMachineJSON(fromMermaidState(toText(json)))].map((config) => {
      const actor = createActor(machineFromJSON(config, sources)).start();
      for (const event of events) actor.send(event);
      const { value, status } = actor.getSnapshot();
      return { value, status };
    });
  const expectSame = (runs: any[], expected: any) =>
    expect(runs).toEqual([expected, expected]);

  it.each([
    [true, 'exit'],
    [false, { inside: 'retry' }],
  ])('keep the order of guarded transitions (%s)', (isOk, value) => {
    const json = {
      initial: 'inside',
      states: {
        inside: {
          initial: 'a',
          states: {
            a: {
              on: {
                GO: [
                  { target: '#exit', guard: { type: 'ok' } },
                  { target: 'retry' },
                ],
              },
            },
            retry: {},
          },
        },
        exit: { id: 'exit' },
      },
    };
    expectSame(getRuns(json, [{ type: 'GO' }], { guards: { ok: () => isOk } }), {
      value,
      status: 'active',
    });
  });

  it('complete when the machine has transitions of its own', () => {
    const json = {
      id: 'app',
      initial: 'a',
      on: { CANCEL: { target: '.cancelled' } },
      states: { a: {}, cancelled: { type: 'final' } },
    };
    expectSame(getRuns(json, [{ type: 'CANCEL' }]), {
      value: 'cancelled',
      status: 'done',
    });
  });

  it('keep regions of the machine itself', () => {
    const json = {
      type: 'parallel',
      states: {
        a: { initial: 'one', states: { one: { on: { GO: { target: 'two' } } }, two: {} } },
        b: { initial: 'one', states: { one: {} } },
      },
    };
    expectSame(getRuns(json, [{ type: 'GO' }]), {
      value: { a: 'two', b: 'one' },
      status: 'active',
    });
  });

  it('can reset to the machine itself', () => {
    const json = {
      id: 'm',
      initial: 'idle',
      states: {
        idle: { on: { GO: { target: 'running' } } },
        running: { on: { RESET: { target: '#m' } } },
      },
    };
    expectSame(getRuns(json, [{ type: 'GO' }]), {
      value: 'running',
      status: 'active',
    });
    expectSame(getRuns(json, [{ type: 'GO' }, { type: 'RESET' }]), {
      value: 'idle',
      status: 'active',
    });
  });

  it('keep a composite state that is drawn alone', () => {
    const json = fromText(`
      [*] --> Active
      state Active {
        [*] --> a
      }`);
    expect(json).toMatchObject({ initial: 'Active', states: { Active: {} } });
  });

  it('keep the event fields that must match', () => {
    const json = {
      initial: 'a',
      states: {
        a: {
          on: {
            GO: [
              { target: 'accepted', matches: { valid: 'yes', text: '} [x] / y' } },
              { target: 'rejected' },
            ],
          },
        },
        accepted: {},
        rejected: {},
      },
    };
    expectSame(getRuns(json, [{ type: 'GO', valid: 'no' }]), {
      value: 'rejected',
      status: 'active',
    });
    expectSame(getRuns(json, [{ type: 'GO', valid: 'yes', text: '} [x] / y' }]), {
      value: 'accepted',
      status: 'active',
    });
  });

  it('keep invoked actors with the same source apart', () => {
    const invoke = [
      { id: 'fast', src: 'load', onDone: { target: 'b' } },
      { id: 'slow', src: 'load', onDone: { target: 'c' } },
      { src: 'load', onError: { target: 'c' } },
    ];
    const json = { initial: 'a', states: { a: { invoke }, b: {}, c: {} } };
    expect(toMachineJSON(fromMermaidState(toText(json))).states!.a.invoke).toEqual([
      invoke[0],
      invoke[1],
      invoke[2],
    ]);
  });

  it('keep the timeouts of invoked actors', () => {
    const invoke = [{ src: 'load', timeout: 3000, onTimeout: { target: 'b' } }];
    const json = { initial: 'a', states: { a: { invoke }, b: {} } };
    const text = toText(json);
    expect(text).toContain('a --> b : onTimeout(load) after 3000ms');
    const converted = toMachineJSON(fromMermaidState(text));
    expect(converted.states!.a.invoke).toEqual(invoke);

    const clock = new xstateV6.SimulatedClock();
    const actor = createActor(
      machineFromJSON(converted, {
        actors: { load: createAsyncLogic({ run: () => new Promise(() => {}) }) },
      }),
      { clock },
    ).start();
    clock.increment(2999);
    expect(actor.getSnapshot().value).toBe('a');
    clock.increment(1);
    expect(actor.getSnapshot().value).toBe('b');

    expect(() => fromText('a --> b : onTimeout(load)')).toThrow(
      'needs a delay, such as "onTimeout(load) after 1000ms"',
    );
  });
});
