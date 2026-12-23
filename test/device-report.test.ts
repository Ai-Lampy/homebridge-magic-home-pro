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
    socket.end(bytes[0] === 0x81 ? Buffer.from(reply, 'hex') : Buffer.alloc(0));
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
    const result = await deviceReport(host, '0.7.1-beta.2', '5.31.0');
    expect(requests).toEqual(['818a8b96', 'ef0177']);
    expect(result.status).toBe('Unsupported');
    expect(result.report).toContain('header 0xea');
    expect(result.report).not.toContain(host);
    expect(result.report).not.toContain('b609');
    const config = normalizeConfig({ discovery: { enabled: false } });
    const devices = [{ host, source: 'configuration', sources: ['configuration'] }];
    const log = { debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const scan = () => diagnosticScan(config.discovery, devices, log);
    expect(await scan()).toMatchObject([{ tcpReachable: false, unsupportedReply: true }]);
    reply = '';
    expect((await scan())[0]?.unsupportedReply).toBeUndefined();
    expect((await deviceReport(host, 'test')).status).toBe('Offline');
    reply = '814123614110640000000400f0ef';
    const online = await deviceReport(host, 'test');
    expect(online.status).toBe('Online');
    expect(online.report).toContain('Detected control: dimmer');
    expect(online.report).toContain('Power: On');
    expect(online.report).not.toContain(reply);
    expect(requests.every(packet => ['818a8b96', 'ef0177'].includes(packet))).toBe(true);
  } finally {
    server.close();
  }
});
