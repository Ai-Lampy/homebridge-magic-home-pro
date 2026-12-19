import * as discovery from '../src/discovery.js';
import { describe, expect, it, vi } from 'vitest';
import { MagicHomeTransport, parseState } from '../src/transport.js';
import { MagicHomePlatform } from '../src/platform.js';

describe('scan concurrency', () => {
  it('prevents overlapping scans', async () => {
    let release!: () => void;
    const work = new Promise<Set<string>>(resolve => { release = () => resolve(new Set(['device'])); });
    const platform = Object.create(MagicHomePlatform.prototype) as MagicHomePlatform & {
      scanPromise?: Promise<Set<string>>;
      performScan: () => Promise<Set<string>>;
      log: { debug: (message: string) => void };
    };
    platform.scanPromise = undefined;
    platform.log = { debug: vi.fn() };
    platform.performScan = vi.fn(() => work);
    const first = platform.scan();
    const second = platform.scan();
    expect(platform.performScan).toHaveBeenCalledTimes(1);
    release();
    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(firstResult).toEqual(new Set(['device']));
    expect(secondResult).toBe(firstResult);
  });

  it('clears cached colour overrides when they are disabled in configuration', () => {
    const platform = Object.create(MagicHomePlatform.prototype) as MagicHomePlatform;
    const merged = (platform as unknown as {
      mergeCandidates(input: Array<Record<string, unknown>>): Array<Record<string, unknown>>;
    }).mergeCandidates([
      {
        host: '192.168.1.20', mac: 'AABBCCDDEEFF', colorControl: 'rgbw',
        colorControlOverride: true, colorOrder: 'GRBW', source: 'cache', sources: ['cache'],
      },
      {
        host: '192.168.1.20', mac: 'AABBCCDDEEFF', colorControlOverride: false,
        source: 'configuration', sources: ['configuration'],
      },
    ]);

    expect(merged).toEqual([expect.objectContaining({
      host: '192.168.1.20', colorControlOverride: false,
      sources: ['cache', 'configuration'],
    })]);
    expect(merged[0]).not.toHaveProperty('colorControl');
    expect(merged[0]).not.toHaveProperty('colorOrder');
  });

  it('selects the matching MAC before the previous owner of the IP', async () => {
    const platform = Object.create(MagicHomePlatform.prototype) as MagicHomePlatform;
    const entry = (mac: string, host: string) => ({
      UUID: mac, context: { schemaVersion: 1, stableId: 'mac:' + mac, host, mac },
    });
    const a = entry('112233445566', '192.168.1.2');
    const b = entry('AABBCCDDEEFF', '192.168.1.3');
    const update = vi.fn();
    Object.assign(platform, {
      cached: new Map([[a.context.stableId, a], [b.context.stableId, b]]),
      abortController: new AbortController(), observedMacs: new Map(), startupFailures: new Map(), transportOptions: () => ({}),
      handlers: new Map([[b.UUID, { update }]]), api: { updatePlatformAccessories: vi.fn() },
      log: { info: vi.fn() },
    });
    vi.spyOn(MagicHomeTransport.prototype, 'queryState').mockResolvedValue(
      parseState(Buffer.from([129, 23, 35, 0, 0, 0, 128, 0, 0, 0]), 'current'),
    );
    const probe = platform as unknown as { probeAndRegister(device: object, register: boolean): Promise<string> };
    expect(await probe.probeAndRegister({ host: a.context.host, mac: b.context.mac }, false)).toBe(b.context.stableId);
    expect(update).toHaveBeenCalledOnce();
    expect(a.context.mac).toBe('112233445566');
    expect(b.context.host).toBe(a.context.host);
  });

  it('recovers a previously found device that fails before startup finishes', async () => {
    const device = { host: '192.168.1.20', source: 'cache', sources: ['cache'] };
    const accessory = { UUID: 'uuid', context: { stableId: 'id' } };
    const platform = Object.create(MagicHomePlatform.prototype) as MagicHomePlatform;
    const recoverDevice = vi.fn().mockResolvedValue(undefined);
    Object.assign(platform, {
      startupInProgress: true, startupFailures: new Map(), recoveryTasks: new Map(),
      abortController: new AbortController(), handlers: new Map(), cached: new Map([['id', accessory]]),
      removeExcludedCachedAccessories: vi.fn(), recoverDevice, log: { debug: vi.fn(), warn: vi.fn() },
      scan: async () => {
        platform.deviceWentOffline(accessory as never, device, new Error('timeout'));
        expect(recoverDevice).not.toHaveBeenCalled();
        return new Set(['id']);
      },
    });
    await (platform as unknown as { start(): Promise<void> }).start();
    expect(recoverDevice).toHaveBeenCalledExactlyOnceWith('id', device);
  });

  it('does not start offline recovery while startup recovery owns the device', () => {
    const disable = vi.fn();
    const recoverDevice = vi.fn();
    const platform = Object.create(MagicHomePlatform.prototype) as MagicHomePlatform & Record<string, unknown>;
    Object.assign(platform, {
      startupInProgress: true,
      startupFailures: new Map(),
      recoveryTasks: new Map(),
      abortController: new AbortController(),
      handlers: new Map([['accessory-uuid', { disable }]]),
      recoverDevice,
      log: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    const accessory = {
      UUID: 'accessory-uuid', displayName: 'LED Neon',
      context: { stableId: 'mac:B4E842B4022E' },
    };
    const device = {
      host: '192.168.1.42', mac: 'B4E842B4022E', source: 'cache', sources: ['cache'],
    };

    platform.deviceWentOffline(accessory as never, device, new Error('timed out'));

    expect(disable).toHaveBeenCalledWith('communication failed: timed out');
    expect(recoverDevice).not.toHaveBeenCalled();
    expect((platform as unknown as { recoveryTasks: Map<string, unknown> }).recoveryTasks).toHaveLength(0);
  });
});

describe('shared offline discovery', () => {
  function recoveryHarness() {
    const platform = Object.create(MagicHomePlatform.prototype);
    Object.assign(platform, {
      config: { discovery: { enabled: true } }, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      cached: new Map(), handlers: new Map(), observedMacs: new Map(), abortController: new AbortController(),
      probeAndRegister: vi.fn(async (device: { host: string }) => device.host), disableCachedDevice: vi.fn(),
    });
    return platform;
  }

  it('shares concurrent broadcasts while verifying each controller independently', async () => {
    const scan = vi.spyOn(discovery, 'discoverDevices').mockResolvedValue([]);
    const p = recoveryHarness();
    const recover = (host: string) => p.recoverDevice(host, { host });
    await Promise.all([recover('192.168.1.5'), recover('192.168.1.6')]);
    expect(scan).toHaveBeenCalledOnce();
    expect(p.probeAndRegister).toHaveBeenCalledTimes(2);
    await recover('192.168.1.5');
    expect(scan).toHaveBeenCalledTimes(2);
  });

  it('falls back to the known host if UDP fails', async () => {
    vi.spyOn(discovery, 'discoverDevices').mockRejectedValue(new Error('bind failed'));
    const p = recoveryHarness();
    await p.recoverDevice('192.168.1.7', { host: '192.168.1.7' });
    expect(p.probeAndRegister).toHaveBeenCalledExactlyOnceWith({ host: '192.168.1.7' }, false);
  });

  it('stops without probing or disabling when shutdown interrupts a scan', async () => {
    vi.spyOn(discovery, 'discoverDevices').mockResolvedValue([]);
    const p = recoveryHarness();
    const pending = p.recoverDevice('id', { host: '192.168.1.7' });
    p.shutdown();
    await pending;
    expect(p.probeAndRegister).not.toHaveBeenCalled();
    expect(p.disableCachedDevice).not.toHaveBeenCalled();
  });

  it('stops after five failed attempts with ten-second gaps', async () => {
    vi.useFakeTimers();
    try {
      const scan = vi.spyOn(discovery, 'discoverDevices').mockResolvedValue([]);
      const p = recoveryHarness();
      p.probeAndRegister.mockResolvedValue(undefined);
      const pending = p.recoverDevice('id', { host: '192.168.1.7' });
      await vi.advanceTimersByTimeAsync(39999);
      expect(scan).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(scan).toHaveBeenCalledTimes(5);
      expect(p.disableCachedDevice).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
});
