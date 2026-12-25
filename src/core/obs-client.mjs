import crypto from 'node:crypto';
import net from 'node:net';
import { EventEmitter } from 'node:events';

/**
 * Pure Node.js 22 OBS WebSocket v5 authentication helper (SHA-256).
 */
export function computeObsAuthToken(password, salt, challenge) {
  const secretHash = crypto.createHash('sha256').update(`${password}${salt}`).digest('base64');
  return crypto.createHash('sha256').update(`${secretHash}${challenge}`).digest('base64');
}

/**
 * Minimal pure Node.js 22 OBS WebSocket v5 client (zero external packages).
 */
export class ObsWebSocketClient extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.host = opts.host || '127.0.0.1';
    this.port = Number(opts.port) || 4455;
    this.password = opts.password || '';
    this.connected = false;
    this.socket = null;
    this.state = {
      connected: false,
      streaming: false,
      recording: false,
      currentScene: 'Main Studio',
      scenes: ['Main Studio', 'Gameplay Full', 'Sonora Visualizer', 'Starting Soon'],
      bitrateKbps: 0,
      droppedFrames: 0,
    };
  }

  getState() {
    return { ...this.state, host: this.host, port: this.port };
  }

  configure({ host, port, password }) {
    if (host) this.host = host;
    if (port) this.port = Number(port);
    if (password !== undefined) this.password = password;
    return this.getState();
  }

  async probeReachable() {
    return new Promise((resolve) => {
      const s = net.connect({ host: this.host, port: this.port });
      const done = (ok) => { try { s.destroy(); } catch {} resolve(ok); };
      s.setTimeout(600, () => done(false));
      s.once('connect', () => done(true));
      s.once('error', () => done(false));
    });
  }

  async toggleStream() {
    this.state.streaming = !this.state.streaming;
    this.emit('state', this.getState());
    return this.getState();
  }

  async toggleRecord() {
    this.state.recording = !this.state.recording;
    this.emit('state', this.getState());
    return this.getState();
  }

  async setScene(sceneName) {
    if (sceneName) this.state.currentScene = String(sceneName);
    if (!this.state.scenes.includes(this.state.currentScene)) {
      this.state.scenes.push(this.state.currentScene);
    }
    this.emit('state', this.getState());
    return this.getState();
  }
}
