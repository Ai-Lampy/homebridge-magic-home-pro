import net from 'node:net';
import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import { deviceReport, diagnosticScan } from '../src/diagnostics.js';
import { normalizeConfig } from '../src/config.js';

const host = '192.168.1.88';

it('rejects non-LAN targets before making a connection', async () => {
  const connect = vi.spyOn(net, 'createConnection');
  for (const address of ['127.0.0.1', '10.invalid', '8.8.8.8', '169.254.1.2', 'localhost', '192.168.1.3:80']) {
    await expect(deviceReport(address, 'test')).rejects.toThrow('private LAN');
  }
  expect(connect).not.toHaveBeenCalled();
});

it('uses only read queries, omits raw data and keeps a rejected reply distinct from silence', async () => {
  const requests: string[] = [];
  let reply = 'ea810100b60924660164f000000000640500640000002002010003';
  const server = net.createServer(socket => socket.once('data', bytes => {
    requests.push(bytes.toString('hex'));
    const data = bytes[0] === 0x81 ? Buffer.from(reply, 'hex') : Buffer.alloc(0);
    if (data.length === 17) {
      socket.write(data.subarray(0, 14));
      setTimeout(() => socket.end(data.subarray(14)), 80);
    } else socket.end(data);
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const connect = net.createConnection.bind(net);
  const port = (server.address() as net.AddressInfo).port;
  vi.spyOn(net, 'createConnection').mockImplementation(((target: net.TcpNetConnectOpts) => {
    expect(target).toEqual({ host, port: 5577 });
    return connect({ host: '127.0.0.1', port });
  }) as typeof net.createConnection);
  try {
    const result = await deviceReport(host, '0.7.1-beta.8', '5.31.0');
    expect(requests).toEqual(['818a8b96', 'ef0177']);
    expect(result.status).toBe('Unsupported');
    expect(result.report).toContain('header 0xea');
    expect(result.report).not.toContain(host);
    expect(result.report).not.toContain('b609');
    expect(result.report).not.toContain('rx=');
    expect(result.report).toContain('Homebridge core: unavailable');
    const raw = await deviceReport(host, 'test', undefined, {
      advanced: true, cachedCore: '2.6.0', installedCore: '2.5.1', timeZone: 'UTC',
    });
    expect(raw.status).toBe('Unsupported');
    expect(raw.report).toContain('current rx=' + reply);
    expect(raw.report).toContain('Homebridge core: 2.6.0 (last reported)');
    expect(raw.report).toMatch(/Checked: .*UTC/);
    expect(raw.report).not.toContain(host);
    const config = normalizeConfig({ discovery: { enabled: false } });
    const devices = [{ host, source: 'configuration', sources: ['configuration'] }];
    const log = { debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const scan = () => diagnosticScan(config.discovery, devices, log);
    expect(await scan()).toMatchObject([{ tcpReachable: false, unsupportedReply: true }]);
    reply = 'ea810100b61524616e50f07e8564ff000500640000000102000003';
    const off = await deviceReport(host, 'test');
    expect(off.status).toBe('Online');
    expect(off.report).toContain('Power: Off');
    expect(await scan()).toMatchObject([{ tcpReachable: true, on: false, capability: 'rgb' }]);
    reply = 'ea810100b61524616e50f07fc364ff000500640000000102000003';
    const restart = await deviceReport(host, 'test');
    expect(restart.status).toBe('Online');
    expect(restart.report).toContain('Power: Off');
    expect(restart.report).not.toContain('Brightness:');
    expect(await scan()).toMatchObject([{ tcpReachable: true, on: false, capability: 'rgb' }]);
    reply = 'ea810200b61524616e50f07fc364ff000500640000000102000003';
    const latest = await deviceReport(host, 'test');
    expect(latest.status).toBe('Online');
    expect(latest.report).toContain('Power: Off');
    expect(latest.report).not.toContain('Brightness:');
    expect(latest.report).not.toContain('rx=');
    expect(await scan()).toMatchObject([{ tcpReachable: true, on: false, capability: 'rgb' }]);
    reply = 'ea810200b61523616e50f07fc364ff000500640000000102000003';
    const partial = await deviceReport(host, 'test');
    expect(partial.status).toBe('Online');
    expect(partial.report).toContain('Power: On');
    expect(partial.report).toContain('cached values may be stale');
    expect(await scan()).toMatchObject([{ tcpReachable: true, on: true, unavailableColor: true }]);
    reply = 'ea810100b61523610150f0b46464ff000500640000000102000003';
    expect((await deviceReport(host, 'test')).report).toContain('Brightness unverified');
    expect((await scan())[0]?.brightness).toBeUndefined();
    reply = '';
    expect((await scan())[0]?.unsupportedReply).toBeUndefined();
    expect((await deviceReport(host, 'test')).status).toBe('Offline');
    reply = '814123614110640000000400f0ef';
    const online = await deviceReport(host, 'test', undefined, { installedCore: '2.6.0', timeZone: 'invalid' });
    expect(online.report).toContain('Homebridge core: 2.6.0 (installed)');
    expect(online.report).not.toContain('rx=');
    const extended = reply + '123456';
    reply = extended;
    expect((await deviceReport(host, 'test', undefined, { advanced: true })).report).toContain('rx=' + extended);
    reply = 'ab'.repeat(4097);
    expect((await deviceReport(host, 'test', undefined, { advanced: true })).report).not.toContain('rx=');
    expect(online.status).toBe('Online');
    expect(online.report).toContain('Detected control: dimmer');
    expect(online.report).toContain('Power: On');
    expect(online.report).not.toContain(reply);
    expect(requests.every(packet => ['818a8b96', 'ef0177'].includes(packet))).toBe(true);
  } finally {
    server.close();
  }
});
