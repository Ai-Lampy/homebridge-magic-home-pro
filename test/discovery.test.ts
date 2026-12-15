import dgram from 'node:dgram';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mergeDiscoveredDevices, discoverDevices, parseDiscoveryReply } from '../src/discovery.js';
import { normalizeConfig } from '../src/config.js';

describe('UDP discovery', () => {
  afterEach(() => vi.useRealTimers());

  it('keeps profiles with their MACs when addresses swap or a controller is replaced', () => {
    const a = { host: '192.168.1.2', mac: '112233445566', source: 'udp', sources: ['udp'] };
    const b = { ...a, host: '192.168.1.3', mac: 'AABBCCDDEEFF' };
    const cached = { ...a, name: 'Desk', location: 'Hall', colorOrder: 'GRB' };
    expect(mergeDiscoveredDevices([cached, { ...b, host: a.host }])).toEqual([{ ...b, host: a.host }]);
    const probed = { host: a.host, source: 'subnet-probe', sources: ['subnet-probe'] };
    expect(mergeDiscoveredDevices([cached, { ...b, host: a.host }, probed])[0]?.mac).toBe(b.mac);
    const moved = mergeDiscoveredDevices([cached, { ...b, name: 'Lamp' },
      { ...b, host: a.host }, { ...a, host: b.host }]);
    expect(moved).toEqual(expect.arrayContaining([
      expect.objectContaining({ mac: a.mac, host: b.host, name: 'Desk' }),
      expect.objectContaining({ mac: b.mac, host: a.host, name: 'Lamp' }),
    ]));
    expect(mergeDiscoveredDevices([cached, { ...a, source: 'configuration' }])[0]).not.toHaveProperty('location');
  });

  it('parses whitespace, extra fields and malformed replies', () => {
    expect(parseDiscoveryReply(Buffer.from(' 192.168.1.8 , aa:bb:cc:dd:ee:ff , AK001-ZJ214 ,extra\r\n'), '10.0.0.1', 'en0'))
      .toMatchObject({ host: '192.168.1.8', mac: 'AABBCCDDEEFF', model: 'AK001-ZJ214' });
    expect(parseDiscoveryReply(Buffer.from('\0 \r\n'), '10.0.0.1', 'en0')).toBeUndefined();
    expect(parseDiscoveryReply(Buffer.from('not,a,device'), 'also-bad', 'en0')).toBeUndefined();
  });

  it('discovers a simulated device through a direct-IP target', async () => {
    const server = dgram.createSocket('udp4');
    await new Promise<void>(resolve => server.bind(48899, '127.0.0.1', resolve));
    server.on('message', (_packet, remote) => {
      server.send('127.0.0.1,AABBCCDDEEFF,sim-rgb', remote.port, remote.address);
      server.send('127.0.0.1,AABBCCDDEEFF,sim-rgb', remote.port, remote.address);
    });
    try {
      const config = normalizeConfig({ discovery: { targets: ['127.0.0.1'], limitedBroadcast: false, retries: 1, timeoutMs: 250 } }).discovery;
      const devices = await discoverDevices(config, console, { interfaces: [] });
      expect(devices).toHaveLength(1);
      expect(devices[0]).toMatchObject({ mac: 'AABBCCDDEEFF', model: 'sim-rgb' });
    } finally {
      server.close();
    }
  });
});
