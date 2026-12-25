import { createSocket, type Socket } from 'node:dgram';
import { EventEmitter } from 'node:events';
import { COMMAND_PORT, READ_COMMAND, STATE_PORT, decode, type Message } from './protocol.js';

interface Events {
  message: [message: Message, address: string];
  listening: [];
  error: [error: Error];
}

/** Listens for purifier broadcasts and sends read requests. It never changes a setting. */
export class PurifierClient extends EventEmitter<Events> {
  private socket?: Socket;
  private retry?: NodeJS.Timeout;
  private closed = false;

  constructor(
    private readonly statePort = STATE_PORT,
    private readonly commandPort = COMMAND_PORT,
    private readonly retryMs = 30_000,
  ) {
    super();
  }

  start(): void {
    const socket = createSocket({ type: 'udp4', reuseAddr: true });
    this.socket = socket;
    socket.on('message', (data, remote) => {
      const message = decode(data);
      if (message) {
        this.emit('message', message, remote.address);
      }
    });
    socket.on('listening', () => this.emit('listening'));
    socket.on('error', error => {
      // Always reopen: a network blip must not stop updates until a restart.
      if (this.socket !== socket) {
        return;
      }
      this.socket = undefined;
      socket.close();
      if (!this.closed) {
        this.emit('error', error);
        this.retry = setTimeout(() => this.start(), this.retryMs);
      }
    });
    socket.bind(this.statePort);
  }

  read(address: string): void {
    // A failed send is the same as a missing reply, and the caller handles that.
    this.socket?.send(READ_COMMAND, this.commandPort, address, () => undefined);
  }

  stop(): void {
    this.closed = true;
    clearTimeout(this.retry);
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
  }
}
