import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

/**
 * OBS WebSocket v5 authentication string (SHA-256, base64), per the obs-websocket 5.x spec.
 */
export function computeObsAuthToken(password, salt, challenge) {
  const secretHash = crypto.createHash('sha256').update(`${password}${salt}`).digest('base64');
  return crypto.createHash('sha256').update(`${secretHash}${challenge}`).digest('base64');
}

const OP = { HELLO: 0, IDENTIFY: 1, IDENTIFIED: 2, EVENT: 5, REQUEST: 6, RESPONSE: 7 };
// General (1) | Scenes (4) | Inputs (8) | Outputs (64)
const EVENT_SUBSCRIPTIONS = 1 | 4 | 8 | 64;

/**
 * Real OBS WebSocket v5 client built on Node 22's global WebSocket (no packages).
 * Connects to OBS (Tools → WebSocket Server Settings), keeps scene/stream/record state in sync
 * through events, and reconnects automatically while enabled.
 */
export class ObsWebSocketClient extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.host = opts.host || '127.0.0.1';
    this.port = Number(opts.port) || 4455;
    this.password = opts.password || '';
    this.enabled = Boolean(opts.enabled);
    this.reconnectMs = opts.reconnectMs ?? 10000;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? 4000;
    this.WebSocketImpl = opts.WebSocketImpl || globalThis.WebSocket;
    this.ws = null;
    this._seq = 0;
    this._pending = new Map();
    this._reconnectTimer = null;
    this._statusTimer = null;
    this._gen = 0;
    this.state = this._emptyState();
  }

  _emptyState() {
    return {
      status: 'disabled', // disabled | connecting | connected | error
      error: null,
      obsVersion: null,
      streaming: false,
      recording: false,
      currentScene: null,
      scenes: [],
      streamTimecode: null,
      recordTimecode: null,
      droppedFrames: 0,
      congestion: 0,
    };
  }

  get connected() {
    return this.state.status === 'connected';
  }

  getState() {
    return { ...this.state, enabled: this.enabled, host: this.host, port: this.port, hasPassword: Boolean(this.password) };
  }

  configure({ host, port, password, enabled } = {}) {
    if (host !== undefined) this.host = String(host || '127.0.0.1');
    if (port !== undefined) this.port = Number(port) || 4455;
    if (password !== undefined) this.password = String(password || '');
    if (enabled !== undefined) this.enabled = Boolean(enabled);
    this.disconnect();
    if (this.enabled) this.connect().catch(() => {});
    else this._setState({ status: 'disabled', error: null });
    return this.getState();
  }

  _setState(patch) {
    Object.assign(this.state, patch);
    this.emit('state', this.getState());
  }

  connect() {
    if (!this.WebSocketImpl) {
      this._setState({ status: 'error', error: 'WebSocket is not available in this Node.js runtime' });
      return Promise.reject(new Error(this.state.error));
    }
    clearTimeout(this._reconnectTimer);
    this._reconnectTimer = null;
    this._stopStatusPolling();
    const prev = this.ws;
    this.ws = null;
    if (prev) {
      prev.onclose = null;
      prev.onmessage = null;
      try { prev.close(); } catch {}
    }
    const gen = ++this._gen;
    this._setState({ status: 'connecting', error: null });
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        if (err) reject(err); else resolve(this.getState());
      };
      let ws;
      try {
        ws = new this.WebSocketImpl(`ws://${this.host}:${this.port}`);
      } catch (e) {
        this._setState({ status: 'error', error: e.message });
        this._scheduleReconnect();
        done(e);
        return;
      }
      this.ws = ws;
      const connectTimer = setTimeout(() => {
        if (gen !== this._gen) return;
        if (!settled) {
          try { ws.close(); } catch {}
          this._setState({ status: 'error', error: 'Timed out connecting to OBS' });
          done(new Error('Timed out connecting to OBS'));
        }
      }, this.requestTimeoutMs + 1000);
      connectTimer.unref?.();

      ws.onmessage = async (ev) => {
        if (gen !== this._gen) { clearTimeout(connectTimer); return; }
        let msg;
        try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')); } catch { return; }
        if (msg.op === OP.HELLO) {
          const d = { rpcVersion: 1, eventSubscriptions: EVENT_SUBSCRIPTIONS };
          const auth = msg.d?.authentication;
          if (auth) {
            if (!this.password) {
              clearTimeout(connectTimer);
              this._setState({ status: 'error', error: 'OBS requires a password' });
              try { ws.close(); } catch {}
              done(new Error('OBS requires a password'));
              return;
            }
            d.authentication = computeObsAuthToken(this.password, auth.salt, auth.challenge);
          }
          this._setState({ obsVersion: msg.d?.obsWebSocketVersion || null });
          ws.send(JSON.stringify({ op: OP.IDENTIFY, d }));
        } else if (msg.op === OP.IDENTIFIED) {
          clearTimeout(connectTimer);
          this._setState({ status: 'connected', error: null });
          try { await this.refresh(); } catch {}
          if (gen === this._gen) this._startStatusPolling();
          done();
        } else if (msg.op === OP.RESPONSE) {
          const p = this._pending.get(msg.d?.requestId);
          if (!p) return;
          this._pending.delete(msg.d.requestId);
          clearTimeout(p.timer);
          if (msg.d.requestStatus?.result) p.resolve(msg.d.responseData || {});
          else p.reject(new Error(msg.d.requestStatus?.comment || `OBS request failed (${msg.d.requestStatus?.code})`));
        } else if (msg.op === OP.EVENT) {
          this._onEvent(msg.d?.eventType, msg.d?.eventData || {});
        }
      };
      ws.onerror = () => {};
      ws.onclose = (ev) => {
        clearTimeout(connectTimer);
        if (gen !== this._gen) {
          if (!settled) done(new Error('OBS connection superseded'));
          return;
        }
        this._stopStatusPolling();
        for (const [, p] of this._pending) { clearTimeout(p.timer); p.reject(new Error('OBS connection closed')); }
        this._pending.clear();
        this.ws = null;
        if (this.state.status !== 'error' || !this.state.error) {
          const reason = ev?.code === 4009 ? 'Wrong OBS password' : 'OBS not reachable';
          this._setState({ status: this.enabled ? 'error' : 'disabled', error: this.enabled ? reason : null, streaming: false, recording: false });
        }
        if (!settled) done(new Error(this.state.error || 'OBS connection closed'));
        this._scheduleReconnect();
      };
    });
  }

  disconnect() {
    this._gen += 1;
    clearTimeout(this._reconnectTimer);
    this._reconnectTimer = null;
    this._stopStatusPolling();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.onmessage = null;
      try { ws.close(); } catch {}
    }
    for (const [, p] of this._pending) { clearTimeout(p.timer); p.reject(new Error('Disconnected')); }
    this._pending.clear();
    Object.assign(this.state, this._emptyState(), { status: this.enabled ? 'error' : 'disabled' });
  }

  _scheduleReconnect() {
    clearTimeout(this._reconnectTimer);
    if (!this.enabled || !this.reconnectMs) return;
    this._reconnectTimer = setTimeout(() => this.connect().catch(() => {}), this.reconnectMs);
    this._reconnectTimer.unref?.();
  }

  _startStatusPolling() {
    this._stopStatusPolling();
    this._statusTimer = setInterval(() => this._pollOutputs().catch(() => {}), 2000);
    this._statusTimer.unref?.();
  }

  _stopStatusPolling() {
    clearInterval(this._statusTimer);
    this._statusTimer = null;
  }

  _onEvent(type, data) {
    if (type === 'CurrentProgramSceneChanged') this._setState({ currentScene: data.sceneName });
    else if (type === 'StreamStateChanged') this._setState({ streaming: Boolean(data.outputActive) });
    else if (type === 'RecordStateChanged') this._setState({ recording: Boolean(data.outputActive) });
    else if (type === 'SceneListChanged' && Array.isArray(data.scenes)) {
      this._setState({ scenes: data.scenes.map((s) => s.sceneName).reverse() });
    }
  }

  request(requestType, requestData) {
    if (!this.ws || !this.connected) return Promise.reject(new Error('OBS is not connected'));
    const requestId = `es-${++this._seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(requestId);
        reject(new Error(`OBS request ${requestType} timed out`));
      }, this.requestTimeoutMs);
      this._pending.set(requestId, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ op: OP.REQUEST, d: { requestType, requestId, requestData } }));
    });
  }

  async _pollOutputs() {
    const [stream, record] = await Promise.all([
      this.request('GetStreamStatus').catch(() => null),
      this.request('GetRecordStatus').catch(() => null),
    ]);
    const patch = {};
    if (stream) {
      patch.streaming = Boolean(stream.outputActive);
      patch.streamTimecode = stream.outputActive ? stream.outputTimecode || null : null;
      patch.droppedFrames = stream.outputSkippedFrames ?? 0;
      patch.congestion = stream.outputCongestion ?? 0;
    }
    if (record) {
      patch.recording = Boolean(record.outputActive);
      patch.recordTimecode = record.outputActive ? record.outputTimecode || null : null;
    }
    this._setState(patch);
  }

  async refresh() {
    const list = await this.request('GetSceneList');
    this._setState({
      currentScene: list.currentProgramSceneName || null,
      scenes: (list.scenes || []).map((s) => s.sceneName).reverse(),
    });
    await this._pollOutputs();
    return this.getState();
  }

  async toggleStream() {
    const r = await this.request('ToggleStream');
    this._setState({ streaming: Boolean(r.outputActive) });
    return this.getState();
  }

  async toggleRecord() {
    const r = await this.request('ToggleRecord');
    this._setState({ recording: Boolean(r.outputActive) });
    return this.getState();
  }

  async setScene(sceneName) {
    if (!sceneName) throw new Error('Scene name required');
    await this.request('SetCurrentProgramScene', { sceneName: String(sceneName) });
    this._setState({ currentScene: String(sceneName) });
    return this.getState();
  }

  async saveReplay() {
    await this.request('SaveReplayBuffer');
    return { ok: true };
  }

  async toggleInputMute(inputName) {
    const r = await this.request('ToggleInputMute', { inputName: String(inputName) });
    return { ok: true, inputName, muted: Boolean(r.inputMuted) };
  }
}
