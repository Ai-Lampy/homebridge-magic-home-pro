import net from 'node:net';
import { remapFromDeviceOrder, remapToDeviceOrder } from './capability.js';
import { TCP_CONTROL_PORT } from './settings.js';
import type { Capability, DeviceState } from './types.js';

export const CURRENT_QUERY = Buffer.from([0x81, 0x8a, 0x8b, 0x96]);
export const LEGACY_QUERY = Buffer.from([0xef, 0x01, 0x77]);

const MINIMUM_STATE_RESPONSE_LENGTH = 10;
const CURRENT_STATE_RESPONSE_LENGTH = 14;
const FRAME_IDLE_MS = 30;

export interface TransportOptions {
  powerSession?: PowerSession;
  port?: number;
  timeoutMs?: number;
  trace?: (message: string) => void;
  colorOrder?: string;
}

export interface QueryResult {
  protocol: 'current' | 'legacy';
  outcome: 'valid' | 'timeout' | 'unreachable' | 'malformed' | 'unsupported';
  bytes: number;
  header?: number;
  rx?: string;
}

export class TransportError extends Error {
  constructor(message: string, readonly code: 'timeout' | 'unreachable' | 'malformed' | 'unsupported',
    readonly unsupportedReply = false) {
    super(message);
    this.name = 'TransportError';
  }
}

function checksum(bytes: readonly number[]): number {
  return bytes.reduce((total, value) => total + value, 0) & 0xff;
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

export function capabilityFromResponse(packet: Buffer): Capability {
  const model = packet[1];
  const fixedCapabilities: Readonly<Record<number, Capability>> = {
    0x01: 'rgb',
    0x03: 'cct',
    0x04: 'rgbw',
    0x06: 'rgbw',
    0x07: 'rgbcct',
    0x08: 'rgb',
    0x09: 'cct',
    0x0e: 'rgbcct',
    0x16: 'cct',
    0x17: 'dimmer',
    0x1c: 'cct',
    0x1d: 'dimmer',
    0x1e: 'rgbcct',
    0x21: 'dimmer',
    0x33: 'rgb',
    0x35: 'rgbcct',
    0x41: 'dimmer',
    0x44: 'rgbw',
    0x45: 'rgb',
    0x52: 'cct',
    0x54: 'rgbw',
    0x62: 'cct',
    0x81: 'rgbw',
    0x93: 'switch',
    0x94: 'switch',
    0x95: 'switch',
    0x96: 'switch',
    0x97: 'switch',
    0xe1: 'cct',
  };
  if (model !== undefined && fixedCapabilities[model]) return fixedCapabilities[model];

  // Model 0x25 and some unknown controllers encode their configured output
  // layout in the low nibble of the state mode byte.
  const mode = (packet[4] ?? 0) & 0x0f;
  switch (mode) {
    case 0x01: return 'dimmer';
    case 0x02: return 'cct';
    case 0x03: return 'rgb';
    case 0x04:
    case 0x06: return 'rgbw';
    case 0x05:
    case 0x07: return 'rgbcct';
    default: return 'unknown';
  }
}

export function outputBrightness(
  capability: Capability, red: number, green: number, blue: number, warm: number, cool: number,
): number {
  const white = capability === 'cct' || capability === 'rgbcct'
    ? Math.min(255, warm + cool) : Math.max(warm, cool);
  return Math.round(Math.max(red, green, blue, white) / 255 * 100);
}

export function hsvToRgb(hue: number, saturation: number, brightness: number): [number, number, number] {
  const s = saturation / 100;
  const v = brightness / 100;
  const c = v * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = v - c;
  let rgb: [number, number, number];
  if (hue < 60) rgb = [c, x, 0]; else if (hue < 120) rgb = [x, c, 0];
  else if (hue < 180) rgb = [0, c, x]; else if (hue < 240) rgb = [0, x, c];
  else if (hue < 300) rgb = [x, 0, c]; else rgb = [c, 0, x];
  return rgb.map(value => Math.round((value + m) * 255)) as [number, number, number];
}

// Issue #37: Symphony B6 firmware 21 uses extended HSV state, not standard RGB offsets.
function b6Prefix(packet: Buffer): boolean {
  return packet[0] === 0xea && packet[1] === 0x81 && (packet[2] === 1 || packet[2] === 2)
    && packet[3] === 0 && packet[4] === 0xb6 && packet[5] === 0x15;
}

// #37: after b6Prefix verifies the model/firmware, validate the power marker
// independently from the observed invalid HSV pairs. All other bytes stay fixed.
const B6_PARTIAL_MODE = Buffer.from('616e50f0', 'hex');
const B6_PARTIAL_TAIL = Buffer.from('64ff000500640000000102000003', 'hex');

function b6State(packet: Buffer): DeviceState {
  const power = packet[6];
  if (packet.length === 27 && (power === 0x23 || power === 0x24)
      && packet.subarray(7, 11).equals(B6_PARTIAL_MODE)
      && packet.subarray(13).equals(B6_PARTIAL_TAIL)
      && [0x7e85, 0x7fc3].includes(packet.readUInt16BE(11))) {
    return {
      b6: true, unavailableColor: true, on: power === 0x23, red: 0, green: 0, blue: 0,
      warmWhite: 0, coolWhite: 0, raw: Buffer.from(packet), query: 'current', capability: 'rgb', firmwareBytes: 'b615',
    };
  }
  if (packet.length !== 27 || (power !== 0x23 && power !== 0x24)
      || packet[10] !== 0xf0 || packet[11]! > 180 || packet[12]! > 100 || packet[13]! > 100
      || packet.subarray(22).toString('hex') !== '0102000003') {
    throw new TransportError('Unsupported B6 firmware 21 state layout', 'unsupported');
  }
  const hue = packet[11]! * 2 % 360;
  const saturation = packet[12]!;
  const brightness = packet[13]!;
  const [red, green, blue] = hsvToRgb(hue, saturation, brightness);
  return {
    b6: true, on: power === 0x23, brightness, red, green, blue, warmWhite: 0, coolWhite: 0,
    raw: Buffer.from(packet), query: 'current', capability: 'rgb', firmwareBytes: 'b615',
  };
}

export function powerByte(state: DeviceState): number | undefined {
  return state.raw[state.b6 ? 6 : 2];
}

// LEDENET extended colour-only command (flux_led ProtocolLEDENET25Byte).
export function b6ColorPacket(sequence: number, hue: number, saturation: number, brightness: number): Buffer {
  const body = [0xb0, 0xb1, 0xb2, 0xb3, 0, 1, 2, sequence, 0, 14,
    0xe0, 1, 0, 0xa1, Math.round(hue / 2), Math.round(saturation), Math.round(brightness),
    0, 0, 0, 0, 0x14, 0, 0];
  return Buffer.from([...body, checksum(body)]);
}

export function parseState(packet: Buffer, query: 'current' | 'legacy', colorOrder?: string): DeviceState {
  if (packet.length < 10) throw new TransportError(`State response is only ${packet.length} bytes`, 'malformed');
  if (query === 'current' && b6Prefix(packet)) return b6State(packet);
  const offset = packet[0] === 0x81 ? 0 : packet[0] === 0xef ? 0 : -1;
  if (offset < 0) throw new TransportError(`Unknown response header 0x${packet[0]?.toString(16) ?? 'none'}`, 'unsupported');
  const capability = capabilityFromResponse(packet);
  const [red, green, blue, warmWhite, coolWhite] = remapFromDeviceOrder([
    packet[6] ?? 0,
    packet[7] ?? 0,
    packet[8] ?? 0,
    packet[9] ?? 0,
    packet[10] ?? 0,
  ], colorOrder);
  return {
    on: packet[2] === 0x23,
    brightness: outputBrightness(capability, red, green, blue, warmWhite, coolWhite),
    red,
    green,
    blue,
    warmWhite,
    coolWhite,
    raw: Buffer.from(packet),
    query,
    capability,
    firmwareBytes: packet.subarray(0, Math.min(packet.length, 6)).toString('hex'),
  };
}

export function buildPowerCommand(on: boolean): Buffer {
  const bytes = [0x71, on ? 0x23 : 0x24, 0x0f];
  return Buffer.from([...bytes, checksum(bytes)]);
}

export function buildColorCommand(
  capability: Capability,
  color: { red: number; green: number; blue: number; warmWhite?: number; coolWhite?: number },
  colorOrder?: string,
): Buffer {
  const red = clampByte(color.red);
  const green = clampByte(color.green);
  const blue = clampByte(color.blue);
  const warm = clampByte(color.warmWhite ?? 0);
  const cool = clampByte(color.coolWhite ?? 0);
  const [deviceRed, deviceGreen, deviceBlue, deviceWarm, deviceCool] = remapToDeviceOrder(
    [red, green, blue, warm, cool],
    colorOrder,
  );
  let body: number[];
  if (capability === 'dimmer') {
    const brightness = Math.max(red, green, blue, warm, cool);
    body = [0x31, brightness, 0x00, 0x00, 0x00, 0x00, 0x0f];
  } else if (capability === 'rgbcct' || capability === 'cct') {
    body = [0x31, deviceRed, deviceGreen, deviceBlue, deviceWarm, deviceCool, 0xf0, 0x0f];
  } else {
    body = [0x31, deviceRed, deviceGreen, deviceBlue, capability === 'rgbw' ? deviceWarm : 0, 0x00, 0x0f];
  }
  return Buffer.from([...body, checksum(body)]);
}

function closeSocket(socket: net.Socket): void {
  if (socket.destroyed) return;
  socket.end();
  socket.setTimeout(200, () => socket.destroy());
  socket.unref();
}

// Owned by one accessory's serial queue. Never mix power acknowledgements
// with state frames. Keep only a responsive socket, for a short burst.
export class PowerSession {
  private idle?: net.Socket;
  private timer?: NodeJS.Timeout;

  close(): void {
    clearTimeout(this.timer);
    if (this.idle) closeSocket(this.idle);
    delete this.idle;
  }

  async send(host: string, port: number, packet: Buffer, timeout: number): Promise<void> {
    clearTimeout(this.timer);
    const previous = this.idle;
    delete this.idle;
    const reuse = previous?.writable && !previous.readableEnded && !previous.destroyed;
    const socket = reuse ? previous : net.createConnection({ host, port });
    socket.setNoDelay(true);
    if (!reuse) socket.on('error', () => socket.destroy());
    const acknowledged = await new Promise<boolean>((resolve, reject) => {
      let grace: NodeJS.Timeout | undefined;
      let settled = false;
      let wrote = false;
      let response = Buffer.alloc(0);
      const deadline = setTimeout(() => finish(false, 'power timeout'), timeout);
      const finish = (ack: boolean, failure?: string): void => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        clearTimeout(grace);
        socket.off('data', data).off('error', error).off('close', closed).off('end', closed);
        if (failure || (!ack && reuse)) {
          socket.destroy();
          reject(new TransportError(failure ?? 'Power acknowledgement missing on reused connection', 'unreachable'));
        } else resolve(ack);
      };
      const error = (err: Error) => finish(false, err.message);
      const closed = () => finish(false, wrote ? undefined : 'Controller closed during power command');
      const data = (chunk: Buffer) => {
        response = Buffer.concat([response, chunk]);
        if (response.length >= 4) {
          const valid = [0xf0, 0x0f, 0x00].includes(response[0]!) && response[1] === 0x71
            && checksum([...response.subarray(0, 3)]) === response[3];
          if (valid && response[2] !== packet[1]) finish(false, 'Controller reported different power');
          else finish(valid);
        }
      };
      socket.on('data', data).once('error', error).once('close', closed).once('end', closed);
      socket.write(packet, err => {
        if (settled) return;
        if (err) return error(err);
        wrote = true;
        grace = setTimeout(() => finish(false), 75);
      });
    });
    if (!acknowledged || socket.destroyed || socket.readableEnded) return closeSocket(socket);
    this.idle = socket;
    this.timer = setTimeout(() => this.close(), 350);
    this.timer.unref();
  }
}

export class MagicHomeTransport {
  private readonly powerSession: PowerSession | undefined;
  private readonly port: number;
  private readonly timeoutMs: number;
  private readonly trace: ((message: string) => void) | undefined;
  private readonly colorOrder: string | undefined;

  constructor(private readonly host: string, options: TransportOptions = {}) {
    this.powerSession = options.powerSession;
    this.port = options.port ?? TCP_CONTROL_PORT;
    this.timeoutMs = options.timeoutMs ?? 3000;
    this.trace = options.trace;
    this.colorOrder = options.colorOrder;
  }

  private exchange(packet: Buffer, expectReply: boolean, capture?: (data: Buffer) => void): Promise<Buffer> {
    this.trace?.(`TCP ${this.host}:${this.port} tx=${packet.toString('hex')}`);
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      const chunks: Buffer[] = [];
      let settled = false;
      let frameTimer: NodeJS.Timeout | undefined;
      const collectedResponse = (): Buffer => Buffer.concat(chunks);
      const expectedResponseLength = (response: Buffer): number | undefined => {
        // Current-protocol controllers normally return a 14-byte state frame.
        // Legacy and older variants do not expose a reliable length field, so
        // those frames are completed by EOF or the short inter-chunk idle gap.
        if (packet.equals(CURRENT_QUERY) && response[0] === 0x81) return CURRENT_STATE_RESPONSE_LENGTH;
        return undefined;
      };
      const finish = (error?: Error, result: Buffer = Buffer.alloc(0)): void => {
        if (settled) return;
        settled = true;
        if (capture && socket.bytesRead <= 4096) capture(collectedResponse());
        clearTimeout(deadline);
        if (frameTimer) clearTimeout(frameTimer);
        if (error) socket.destroy();
        else closeSocket(socket);
        if (error) {
          reject(error);
        } else {
          if (result.length > 0) this.trace?.(`TCP ${this.host}:${this.port} rx=${result.toString('hex')}`);
          resolve(result);
        }
      };
      const scheduleFrameCompletion = (): void => {
        if (frameTimer) clearTimeout(frameTimer);
        frameTimer = setTimeout(() => {
          const result = collectedResponse();
          if (result.length >= MINIMUM_STATE_RESPONSE_LENGTH) finish(undefined, result);
        }, FRAME_IDLE_MS);
      };
      // A socket inactivity timer alone can be extended indefinitely by partial data.
      const deadline = setTimeout(() => {
        const result = collectedResponse();
        if (expectReply && result.length >= MINIMUM_STATE_RESPONSE_LENGTH) finish(undefined, result);
        else finish(new TransportError(`TCP ${this.host}:${this.port} timed out`, 'timeout'));
      }, this.timeoutMs);
      socket.once('close', () => finish(new TransportError('Controller connection closed', 'unreachable')));
      socket.once('error', error => finish(new TransportError(`TCP ${this.host}:${this.port} unreachable: ${error.message}`, 'unreachable')));
      socket.on('data', chunk => {
        if (settled || !expectReply) return;
        if (socket.bytesRead > 4096) {
          finish(new TransportError('Oversized state response', 'malformed'));
          return;
        }
        chunks.push(Buffer.from(chunk));
        // Advanced diagnostics wait for EOF or the bounded read deadline so
        // trailing fragments are included even after a normal 14-byte frame.
        if (capture) return;
        const result = collectedResponse();
        const expectedLength = expectedResponseLength(result);
        if (expectedLength !== undefined && result.length >= expectedLength) {
          finish(undefined, result.subarray(0, expectedLength));
          return;
        }
        if (packet.equals(CURRENT_QUERY) && b6Prefix(result) && result.length < 27) return;
        if (result.length >= MINIMUM_STATE_RESPONSE_LENGTH) scheduleFrameCompletion();
      });
      socket.once('connect', () => socket.write(packet, error => {
        if (error) finish(new TransportError(`TCP write failed: ${error.message}`, 'unreachable'));
        else if (!expectReply) finish();
      }));
      socket.once('end', () => {
        const result = collectedResponse();
        if (result.length > 0) finish(undefined, result);
        else if (expectReply) finish(new TransportError('Controller closed without a response', 'malformed'));
      });
    });
  }

  async queryState(results: QueryResult[] = [], advanced = false): Promise<DeviceState> {
    const failures: string[] = [];
    for (const [name, query] of [['current', CURRENT_QUERY], ['legacy', LEGACY_QUERY]] as const) {
      let response: Buffer | undefined;
      let rx: string | undefined;
      try {
        response = await this.exchange(query, true, advanced ? data => { rx = data.toString('hex'); } : undefined);
        const state = parseState(response, name, this.colorOrder);
        results.push({ protocol: name, outcome: 'valid', bytes: response.length, header: response[0]!, ...(rx ? { rx } : {}) });
        return state;
      } catch (error) {
        results.push({
          protocol: name, outcome: error instanceof TransportError ? error.code : 'unreachable',
          ...(rx ? { rx } : {}),
          bytes: response?.length ?? (rx ? rx.length / 2 : 0), ...(response?.length ? { header: response[0]! } : {}),
        });
        failures.push(`${name}: ${(error as Error).message}`);
      }
    }
    throw new TransportError(`No supported state protocol (${failures.join('; ')})`, 'unsupported',
      results.some(result => result.outcome === 'unsupported' && result.bytes > 0));
  }

  async setPower(on: boolean): Promise<void> {
    const packet = buildPowerCommand(on);
    if (!this.powerSession) {
      await this.exchange(packet, false);
      return;
    }
    this.trace?.(`TCP ${this.host}:${this.port} tx=${packet.toString('hex')}`);
    await this.powerSession.send(this.host, this.port, packet, this.timeoutMs);
  }

  async setB6Color(sequence: number, hue: number, saturation: number, brightness: number): Promise<void> {
    await this.exchange(b6ColorPacket(sequence, hue, saturation, brightness), false);
  }

  async setColor(capability: Capability, color: Parameters<typeof buildColorCommand>[1]): Promise<void> {
    await this.exchange(buildColorCommand(capability, color, this.colorOrder), false);
  }
}
