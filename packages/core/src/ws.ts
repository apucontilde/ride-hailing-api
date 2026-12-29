import {
  WS_PATH,
  isServerMessage,
  type ClientMessage,
  type DriverLocationMessage,
  type PongMessage,
  type RideOfferMessage,
  type RideStopProgressMessage,
  type RideUpdatedMessage,
  type ServerMessage,
} from '@ride-hailing/api-client';
import { retryDelay, type BackoffOptions } from './retry.js';

export type RideEventMap = {
  'ride.offer': RideOfferMessage;
  'ride.updated': RideUpdatedMessage;
  'ride.stop_progress': RideStopProgressMessage;
  'driver.location': DriverLocationMessage;
  pong: PongMessage;
};
export type RideEventType = keyof RideEventMap;
export type ConnectionStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed' | 'stopped';

/** Minimal overlap of the browser and React Native WebSocket implementations. */
export interface SocketLike {
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}

export type SocketFactory = (url: string) => SocketLike;

export const browserSocketFactory: SocketFactory = (url) =>
  new WebSocket(url) as unknown as SocketLike;

type TimerHandle = unknown;

export interface SocketTimers {
  setInterval(handler: () => void, ms: number): TimerHandle;
  clearInterval(handle: TimerHandle): void;
  setTimeout(handler: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}

const runtimeTimers: SocketTimers = {
  setInterval: (handler, ms) => globalThis.setInterval(handler, ms),
  clearInterval: (handle) => globalThis.clearInterval(handle as ReturnType<typeof setInterval>),
  setTimeout: (handler, ms) => globalThis.setTimeout(handler, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface ReconnectOptions extends BackoffOptions {
  readonly maxAttempts?: number;
}

export const DEFAULT_RECONNECT: Readonly<ReconnectOptions> = {
  maxAttempts: 8,
  baseDelayMs: 500,
  maxDelayMs: 30_000,
  factor: 2,
};

export const DEFAULT_HEARTBEAT_MS = 20_000;
export const DEFAULT_PONG_TIMEOUT_MS = 10_000;

export interface RideSocketOptions {
  /** API origin; http(s) is converted to ws(s). */
  readonly baseUrl: string;
  /** Called on every (re)connect so a refreshed token is used. */
  readonly tokenProvider: () => string | undefined;
  readonly wsPath?: string;
  readonly socketFactory?: SocketFactory;
  readonly heartbeatIntervalMs?: number;
  readonly pongTimeoutMs?: number;
  readonly reconnect?: Partial<ReconnectOptions>;
  readonly timers?: SocketTimers;
}

/** Browsers cannot set upgrade headers, so /ws accepts the token in the query. */
export function buildWsUrl(
  baseUrl: string,
  token: string | undefined,
  wsPath: string = WS_PATH,
): string {
  const origin = baseUrl.replace(/\/+$/, '').replace(/\/api\/v1$/, '');
  const url = new URL(wsPath, `${origin}/`);
  if (url.protocol === 'http:') url.protocol = 'ws:';
  else if (url.protocol === 'https:') url.protocol = 'wss:';
  if (token) url.searchParams.set('access_token', token);
  return url.toString();
}

function detach(socket: SocketLike): void {
  socket.onopen = null;
  socket.onmessage = null;
  socket.onerror = null;
  socket.onclose = null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * The API broadcasts `{type, data}`; the typed event shapes describe `data`.
 * Normalize at the socket boundary so screens never see a nested event. Flat
 * frames remain accepted for older harnesses and direct unit tests.
 */
export function normalizeServerMessage(value: unknown): unknown {
  if (!isRecord(value) || !isRecord(value.data) || typeof value.type !== 'string') return value;
  return { ...value.data, type: value.type };
}

/** Typed /ws client with app-level ping/pong heartbeat and backoff reconnect. */
export class RideSocketService {
  private readonly options: {
    readonly baseUrl: string;
    readonly tokenProvider: () => string | undefined;
    readonly wsPath: string;
    readonly socketFactory: SocketFactory;
    readonly heartbeatIntervalMs: number;
    readonly pongTimeoutMs: number;
    readonly timers: SocketTimers;
    readonly reconnect: ReconnectOptions;
  };
  private readonly eventListeners = new Map<RideEventType, Set<(message: ServerMessage) => void>>();
  private readonly statusListeners = new Set<(status: ConnectionStatus) => void>();
  private socket: SocketLike | undefined;
  private status: ConnectionStatus = 'idle';
  private attempt = 0;
  private running = false;
  private heartbeatHandle: TimerHandle = undefined;
  private pongHandle: TimerHandle = undefined;
  private reconnectHandle: TimerHandle = undefined;

  constructor(options: RideSocketOptions) {
    this.options = {
      baseUrl: options.baseUrl,
      tokenProvider: options.tokenProvider,
      wsPath: options.wsPath ?? WS_PATH,
      socketFactory: options.socketFactory ?? browserSocketFactory,
      heartbeatIntervalMs: options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_MS,
      pongTimeoutMs: options.pongTimeoutMs ?? DEFAULT_PONG_TIMEOUT_MS,
      timers: options.timers ?? runtimeTimers,
      reconnect: { ...DEFAULT_RECONNECT, ...options.reconnect },
    };
  }

  on<K extends RideEventType>(type: K, listener: (payload: RideEventMap[K]) => void): () => void {
    const wrapped = (message: ServerMessage): void => {
      if (message.type === type) listener(message as unknown as RideEventMap[K]);
    };
    const listeners = this.eventListeners.get(type)
      ?? new Set<(message: ServerMessage) => void>();
    listeners.add(wrapped);
    this.eventListeners.set(type, listeners);
    return () => {
      listeners.delete(wrapped);
    };
  }

  onStatus(listener: (status: ConnectionStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  getStatus(): ConnectionStatus {
    return this.status;
  }

  connect(): void {
    if (this.running) return;
    this.running = true;
    this.attempt = 0;
    this.open();
  }

  stop(): void {
    this.running = false;
    this.clearReconnect();
    this.clearHeartbeat();
    this.clearPongTimeout();
    const socket = this.socket;
    this.socket = undefined;
    if (socket) {
      detach(socket);
      try {
        socket.close();
      } catch {
        // Closing is best-effort during teardown.
      }
    }
    this.setStatus('stopped');
  }

  send(message: ClientMessage): boolean {
    const socket = this.socket;
    if (!socket || !this.running) return false;
    try {
      socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  acceptRide(rideId: string): boolean {
    return this.send({ type: 'ride.accept', data: { ride_id: rideId } });
  }

  declineRide(rideId: string): boolean {
    return this.send({ type: 'ride.decline', data: { ride_id: rideId } });
  }

  private open(): void {
    if (!this.running) return;
    let socket: SocketLike;
    try {
      socket = this.options.socketFactory(
        buildWsUrl(this.options.baseUrl, this.options.tokenProvider(), this.options.wsPath),
      );
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    this.setStatus(this.attempt === 0 ? 'connecting' : 'reconnecting');

    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.attempt = 0;
      this.setStatus('open');
      this.startHeartbeat();
    };
    socket.onmessage = (event) => {
      if (this.socket === socket) this.handleMessage(event.data);
    };
    socket.onerror = () => {
      if (this.socket === socket) this.teardown(socket);
    };
    socket.onclose = () => {
      if (this.socket === socket) this.teardown(socket);
    };
  }

  private handleMessage(data: unknown): void {
    let parsed: unknown = data;
    if (typeof data === 'string') {
      try {
        parsed = JSON.parse(data);
      } catch {
        return;
      }
    }
    const message = normalizeServerMessage(parsed);
    if (!isServerMessage(message)) return;
    if (message.type === 'pong') this.clearPongTimeout();
    this.emit(message);
  }

  private emit(message: ServerMessage): void {
    switch (message.type) {
      case 'pong':
        this.dispatch('pong', message);
        break;
      case 'ride.offer':
        this.dispatch('ride.offer', message);
        break;
      case 'ride.updated':
        this.dispatch('ride.updated', message);
        break;
      case 'ride.stop_progress':
        this.dispatch('ride.stop_progress', message);
        break;
      case 'driver.location':
        this.dispatch('driver.location', message);
        break;
    }
  }

  private dispatch<K extends RideEventType>(type: K, message: RideEventMap[K]): void {
    for (const listener of this.eventListeners.get(type) ?? []) listener(message as ServerMessage);
  }

  private startHeartbeat(): void {
    this.clearHeartbeat();
    this.ping();
    this.heartbeatHandle = this.options.timers.setInterval(
      () => this.ping(),
      this.options.heartbeatIntervalMs,
    );
  }

  private ping(): void {
    const socket = this.socket;
    if (!socket) return;
    try {
      socket.send(JSON.stringify({ type: 'ping' }));
    } catch {
      this.teardown(socket);
      return;
    }
    this.clearPongTimeout();
    this.pongHandle = this.options.timers.setTimeout(() => {
      if (this.socket === socket) this.teardown(socket);
    }, this.options.pongTimeoutMs);
  }

  private teardown(socket: SocketLike): void {
    this.clearHeartbeat();
    this.clearPongTimeout();
    if (this.socket === socket) this.socket = undefined;
    detach(socket);
    try {
      socket.close();
    } catch {
      // Closing a broken socket is best-effort.
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (!this.running) return;
    const maxAttempts = this.options.reconnect.maxAttempts ?? Number.POSITIVE_INFINITY;
    if (this.attempt >= maxAttempts) {
      this.running = false;
      this.setStatus('closed');
      return;
    }
    const delay = retryDelay(this.attempt + 1, this.options.reconnect);
    this.attempt += 1;
    this.setStatus('reconnecting');
    this.reconnectHandle = this.options.timers.setTimeout(() => {
      this.reconnectHandle = undefined;
      if (this.running) this.open();
    }, delay);
  }

  private setStatus(next: ConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    for (const listener of this.statusListeners) listener(next);
  }

  private clearHeartbeat(): void {
    if (this.heartbeatHandle !== undefined) this.options.timers.clearInterval(this.heartbeatHandle);
    this.heartbeatHandle = undefined;
  }

  private clearPongTimeout(): void {
    if (this.pongHandle !== undefined) this.options.timers.clearTimeout(this.pongHandle);
    this.pongHandle = undefined;
  }

  private clearReconnect(): void {
    if (this.reconnectHandle !== undefined) this.options.timers.clearTimeout(this.reconnectHandle);
    this.reconnectHandle = undefined;
  }
}
