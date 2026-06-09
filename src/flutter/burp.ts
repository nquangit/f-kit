import { createLogger, type Logger } from "../core/logger.js";
import { serializeError } from "../core/serialization.js";

const afInet = 2;

export interface FlutterBurpTarget {
  host: string;
  port?: number;
}

export interface FlutterBurpOptions {
  burpHost: string;
  burpPort: number;
  targets: FlutterBurpTarget[];
  logger?: Logger;
}

export class InterceptHost {
  host: string;
  port?: number;
  resolvedIps: number[];

  constructor(host: string, port?: number) {
    this.host = host;
    this.port = port;
    this.resolvedIps = [];
  }

  addResolvedIp(resolvedIp: number): boolean {
    if (this.resolvedIps.includes(resolvedIp)) {
      return false;
    }
    this.resolvedIps.push(resolvedIp);
    return true;
  }

  hasResolvedIp(resolvedIp: number): boolean {
    return this.resolvedIps.includes(resolvedIp);
  }
}

interface GetaddrinfoState {
  output: NativePointer;
  host: string | null;
  shouldCapture: boolean;
}

export function startFlutterBurp(options: FlutterBurpOptions): InvocationListener[] {
  const logger = options.logger ?? createLogger("flutter.burp");
  const interceptHosts = options.targets.map(target => new InterceptHost(target.host, target.port));

  logger.info("Flutter Burp redirect starting", {
    burpHost: options.burpHost,
    burpPort: options.burpPort,
    targets: interceptHosts.map(target => ({
      host: target.host,
      port: target.port ?? null
    }))
  });

  return captureFlutterBurp({
    ...options,
    logger,
    interceptHosts
  });
}

interface CaptureOptions extends FlutterBurpOptions {
  logger: Logger;
  interceptHosts: InterceptHost[];
}

function captureFlutterBurp(options: CaptureOptions): InvocationListener[] {
  const platformBits = Process.pointerSize === 8 ? 64 : 32;
  const listeners: InvocationListener[] = [];
  const burpIp = littleToBig32(ipToInt(options.burpHost));
  const burpPort = littleToBig16(options.burpPort);

  options.logger.debug("native platform detected", {
    arch: Process.arch,
    platformBits
  });

  const libc = Process.getModuleByName("libc.so");
  const connect = libc.getExportByName("connect");
  const getaddrinfo = libc.getExportByName("getaddrinfo");

  options.logger.debug("libc exports resolved", {
    libc: libc.base,
    connect,
    getaddrinfo
  });

  listeners.push(Interceptor.attach(connect, {
    onEnter(args) {
      const sockaddr = args[1];
      if (sockaddr.isNull() || sockaddr.readU16() !== afInet) {
        return;
      }

      const originalPort = bigToLittle16(sockaddr.add(2).readU16());
      const originalIp = platformBits === 64
        ? sockaddr.add(4).readU64().toNumber()
        : sockaddr.add(4).readU32();

      for (const interceptHost of options.interceptHosts) {
        if (!interceptHost.hasResolvedIp(originalIp)) {
          continue;
        }

        sockaddr.add(2).writeU16(burpPort);
        if (platformBits === 64) {
          sockaddr.add(4).writeU64(burpIp);
        } else {
          sockaddr.add(4).writeU32(burpIp);
        }

        options.logger.info("connect redirected", {
          host: interceptHost.host,
          original: `${intToIp(bigToLittle32(originalIp))}:${originalPort}`,
          redirect: `${options.burpHost}:${options.burpPort}`
        });
        break;
      }
    }
  }));

  const getaddrinfoState = new Map<number, GetaddrinfoState>();

  listeners.push(Interceptor.attach(getaddrinfo, {
    onEnter(args) {
      const host = args[0].isNull() ? null : args[0].readCString();
      const state: GetaddrinfoState = {
        output: args[3],
        host,
        shouldCapture: host !== null
          && options.interceptHosts.some(interceptHost => interceptHost.host === host)
      };

      getaddrinfoState.set(this.threadId, state);

      if (state.shouldCapture) {
        options.logger.debug("getaddrinfo target matched", { host: state.host });
      }
    },
    onLeave(retval) {
      const state = getaddrinfoState.get(this.threadId);
      getaddrinfoState.delete(this.threadId);

      if (state === undefined || !retval.equals(0) || !state.shouldCapture || state.host === null) {
        return;
      }

      try {
        const resolvedIp = readFirstIpv4FromAddrinfo(state.output, platformBits);
        if (resolvedIp === null) {
          options.logger.warn("getaddrinfo returned no IPv4 result", { host: state.host });
          return;
        }

        const interceptHost = options.interceptHosts.find(target => target.host === state.host);
        if (interceptHost === undefined) {
          return;
        }

        if (interceptHost.addResolvedIp(resolvedIp)) {
          options.logger.info("target host resolved", {
            host: state.host,
            ip: intToIp(bigToLittle32(resolvedIp)),
            raw: resolvedIp
          });
        }
      } catch (error) {
        options.logger.error("failed to parse getaddrinfo result", {
          host: state.host,
          error: serializeError(error)
        });
      }
    }
  }));

  return listeners;
}

function readFirstIpv4FromAddrinfo(output: NativePointer, platformBits: number): number | null {
  let entry = output.readPointer();
  if (entry.isNull()) {
    return null;
  }

  const aiNextOffset = platformBits === 64 ? 40 : 28;
  while (!entry.isNull()) {
    if (entry.add(4).readU32() === afInet) {
      const aiAddrOffset = platformBits === 64 ? 32 : 24;
      const aiAddr = entry.add(aiAddrOffset).readPointer();
      if (aiAddr.isNull()) {
        return null;
      }

      return platformBits === 64
        ? aiAddr.add(4).readU64().toNumber()
        : aiAddr.add(4).readU32();
    }

    entry = entry.add(aiNextOffset).readPointer();
  }

  return null;
}

function bigToLittle16(value: number): number {
  return ((value & 0xff) << 8) | (value >> 8);
}

function bigToLittle32(value: number): number {
  return ((value << 24) | ((value & 0xff00) << 8) | ((value & 0xff0000) >> 8) | ((value >> 24) & 0xff)) >>> 0;
}

function littleToBig16(value: number): number {
  return bigToLittle16(value);
}

function littleToBig32(value: number): number {
  return bigToLittle32(value);
}

function intToIp(value: number): string {
  return `${value >>> 24}.${(value >> 16) & 255}.${(value >> 8) & 255}.${value & 255}`;
}

function ipToInt(ip: string): number {
  return ip.split(".").reduce((accumulator, octet) => {
    return ((accumulator << 8) + parseInt(octet, 10)) >>> 0;
  }, 0);
}
