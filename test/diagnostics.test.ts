import { describe, expect, it, vi } from 'vitest';
import { normalizeConfig } from '../src/config.js';
import { MagicHomeTransport } from '../src/transport.js';
import { canIdentify, diagnosticScan, identifyLight, localTargets } from '../src/diagnostics.js';
import type { DeviceState, DiscoveredDevice } from '../src/types.js';

const logger = { debug: vi.fn(), warn: vi.fn(), error: vi.fn() };

function state(): DeviceState {
  return {
    on: true,
    brightness: 100,
    red: 255,
    green: 0,
    blue: 0,
    warmWhite: 0,
    coolWhite: 0,
    raw: Buffer.from([0x81, 0x35, 0x23, ...Array(11).fill(0)]),
    query: 'current',
    capability: 'rgb',
    firmwareBytes: '813523612100',
  };
}

describe('diagnostic discovery', () => {
  it('includes configured subnet probing, merges duplicate sources, and retains manual devices', async () => {
    const config = normalizeConfig({
      discovery: { subnetProbe: { enabled: true, cidrs: ['192.168.1.0/30'] } },
    }).discovery;
    const manual: DiscoveredDevice = {
      host: '192.168.1.20',
      name: 'Manual light',
      source: 'configuration',
      sources: ['configuration'],
    };
    const discover = vi.fn(async () => [{
      host: '192.168.1.40',
      mac: 'aa:bb:cc:dd:ee:ff',
      model: 'AK001',
      source: 'udp',
      sources: ['udp'],
    }]);
    const probe = vi.fn(async () => [{
      host: '192.168.1.40',
      source: 'subnet-probe',
      sources: ['subnet-probe'],
    }]);
    const queryState = vi.fn(async () => state());

    const report = await diagnosticScan(config, [manual], logger, {
      discovery: { discover, probe },
      queryState,
    });

    expect(discover).toHaveBeenCalledOnce();
    expect(probe).toHaveBeenCalledOnce();
    expect(queryState).toHaveBeenCalledTimes(2);
    expect(report).toHaveLength(2);
    expect(report).toContainEqual(expect.objectContaining({
      host: '192.168.1.40',
      mac: 'AABBCCDDEEFF',
      model: 'AK001',
      source: 'udp, subnet-probe',
      tcpReachable: true,
    }));
    expect(report).toContainEqual(expect.objectContaining({
      host: '192.168.1.20',
      source: 'configuration',
      tcpReachable: true,
    }));
  });

  it('skips subnet probing when it is disabled', async () => {
    const config = normalizeConfig({ discovery: { subnetProbe: { enabled: false } } }).discovery;
    const discover = vi.fn(async () => []);
    const probe = vi.fn(async () => []);

    await diagnosticScan(config, [], logger, {
      discovery: { discover, probe },
      queryState: async () => state(),
    });

    expect(discover).toHaveBeenCalledOnce();
    expect(probe).not.toHaveBeenCalled();
  });
});

describe('on-demand local checks', () => {
  const iface = (address: string, netmask = '255.255.255.252') => ({ address, netmask, name: 'en0', broadcast: '' });
  it('bounds private addresses, omits the local host and excludes public and loopback networks', () => {
    expect(localTargets([iface('10.0.0.1'), iface('127.0.0.1'), iface('8.8.8.8')])).toEqual(['10.0.0.2']);
    const wide = localTargets(['10.0.0.1', '10.1.0.1', '10.2.0.1'].map(ip => iface(ip, '255.0.0.0')));
    expect(wide).toHaveLength(508);
    expect(wide).not.toContain('10.0.1.1');
  });

  it('finds silent controllers on deep scan only and reuses the successful reply', async () => {
    const response = state();
    response.raw[2] = 0x23;
    const query = vi.spyOn(MagicHomeTransport.prototype, 'queryState').mockResolvedValue(response);
    const config = normalizeConfig({ discovery: { enabled: false } }).discovery;
    const discovery = { interfaces: [iface('192.168.0.1')] };
    expect(await diagnosticScan(config, [], logger, { discovery })).toHaveLength(0);
    expect(query).not.toHaveBeenCalled();
    const report = await diagnosticScan(config, [], logger, { discovery, active: true });
    expect(report).toMatchObject([{ host: '192.168.0.2', on: true, brightness: 100, source: 'active' }]);
    expect(query).toHaveBeenCalledOnce();
    query.mockResolvedValue({ ...state(), raw: Buffer.alloc(14) });
    expect(await diagnosticScan(config, [], logger, { discovery, active: true })).toHaveLength(0);
  });

  const report = { host: '192.168.1.20', tcpReachable: true, capability: 'rgb' as const, protocols: [], source: 'udp' };
  it.each([true, false])('restores and verifies initial power %s without sending colour commands', async on => {
    let current = on;
    const transport = {
      queryState: vi.fn(async () => ({ ...state(), on: current, raw: Buffer.from([0x81, 0x35, current ? 0x23 : 0x24]) })),
      setPower: vi.fn(async (value: boolean) => { current = value; }),
    };
    await expect(identifyLight(report, transport, async () => {})).resolves.toMatchObject({ on });
    expect(transport.setPower.mock.calls).toEqual([[!on], [on]]);
    expect(transport.queryState).toHaveBeenCalledTimes(3);
  });

  const off = { ...state(), on: false, raw: Buffer.from([0x81, 0x35, 0x24]) };
  it('restores after interruption and reports failed restoration', async () => {
    const transport = { queryState: vi.fn().mockResolvedValueOnce(state()).mockResolvedValueOnce(off)
      .mockResolvedValue(state()), setPower: vi.fn() };
    await expect(identifyLight(report, transport, async ms => {
      if (ms === 750) throw new Error('interrupted');
    })).rejects.toThrow('interrupted');
    expect(transport.setPower.mock.calls).toEqual([[false], [true]]);
    transport.queryState.mockResolvedValueOnce(state()).mockResolvedValue(off);
    await expect(identifyLight(report, transport, async () => {})).rejects.toThrow(/restoration/);
  });

  it('does not report success when commands are ignored', async () => {
    const transport = { queryState: vi.fn().mockResolvedValue(state()), setPower: vi.fn() };
    await expect(identifyLight(report, transport, async () => {})).rejects.toThrow(/did not change/);
    expect(transport.setPower.mock.calls).toEqual([[false], [false], [true]]);
  });

  it('blocks switches, unknown, offline and non-local targets and rechecks the controller type', async () => {
    for (const capability of ['switch','unknown'] as const) expect(canIdentify({ ...report, capability })).toBe(false);
    expect(canIdentify({ ...report, host: '8.8.8.8' })).toBe(false);
    expect(canIdentify({ ...report, tcpReachable: false })).toBe(false);
    const transport = { queryState: vi.fn().mockResolvedValue({ ...state(), capability: 'switch' }), setPower: vi.fn() };
    await expect(identifyLight(report, transport)).rejects.toThrow(/changed/);
    transport.queryState.mockResolvedValue({ ...state(), raw: Buffer.alloc(14) });
    await expect(identifyLight(report, transport)).rejects.toThrow(/power state/);
    expect(transport.setPower).not.toHaveBeenCalled();
  });
});
