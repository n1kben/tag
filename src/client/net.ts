// The connection to the server: a WebSocket for everything, plus (when the network allows)
// a WebRTC data channel for the 30-60Hz traffic, snapshots down and inputs up, over UDP so a
// lost packet doesn't stall the ones behind it. See src/server/rtc.ts. ?udp=0 turns it off.
import type { ClientMessage, ServerMessage } from '../shared/protocol';
import { decodeSnapshot, encodeInputs, INPUT_REDUNDANCY, type WireInput } from '../shared/wire';

export class Network {
  private ws: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private outbox: ClientMessage[] = [];
  private playing = false;
  private lastSnapAt = 0;
  private lastAckAt = 0;
  private lastInputAt = 0;
  private ack = 0;
  rtt = 0; // smoothed round-trip time in ms
  onClose: (() => void) | null = null;

  constructor(private handler: (msg: ServerMessage) => void) {}

  /** How snapshots and inputs are travelling right now. */
  get transport(): 'udp' | 'ws' {
    return this.dc?.readyState === 'open' ? 'udp' : 'ws';
  }

  /** Sends now, or once the socket opens (connecting on demand). */
  send(msg: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return;
    }
    if (msg.type === 'input') return; // stale inputs are useless
    if (this.ws && this.ws.readyState > WebSocket.OPEN) this.disconnect();
    this.outbox.push(msg);
    if (!this.ws) this.connect();
  }

  /** The newest inputs (oldest first): over UDP the last few together, else just the newest. */
  sendInputs(recent: WireInput[]): void {
    if (!recent.length) return;
    if (this.dc?.readyState === 'open') {
      const now = performance.now();
      if (now - this.lastInputAt > 500) this.lastAckAt = now;
      this.lastInputAt = now;
      try {
        this.dc.send(encodeInputs(recent.slice(-INPUT_REDUNDANCY)) as Uint8Array<ArrayBuffer>);
        return;
      } catch {
        this.fallback();
      }
    }
    const i = recent[recent.length - 1];
    this.send({ type: 'input', seq: i.seq, mx: i.mx, mz: i.mz, b: i.b, v: i.v });
  }

  // A data channel can stay "open" even when one direction has stopped
  // delivering. Ask the server for WS snapshots too, including on a lost
  // first snapshot when there are no inputs to send yet.
  private checkTransport(pingSentAt: number): void {
    if (!this.playing || this.transport !== 'udp') return;
    // Use when the *answered* WS ping left. A busy main thread (e.g. scene
    // compilation) can block both transports without losing a single packet.
    const unacked = pingSentAt - this.lastInputAt < 500 && pingSentAt - this.lastAckAt > 1500;
    if (pingSentAt - this.lastSnapAt > 1500 || unacked) this.fallback();
  }

  private fallback(): void {
    this.closeRtc();
    if (this.ws?.readyState === WebSocket.OPEN) this.send({ type: 'rtc_stop' });
  }

  private receive(msg: ServerMessage): void {
    if (msg.type === 'match_start') {
      this.playing = true;
      this.ack = this.lastInputAt = 0;
      this.lastSnapAt = this.lastAckAt = performance.now();
    } else if (msg.type === 'snap') {
      this.lastSnapAt = performance.now();
      if (msg.ack > this.ack) {
        this.ack = msg.ack;
        this.lastAckAt = this.lastSnapAt;
      }
    } else if (msg.type === 'match_end' || msg.type === 'welcome' || (msg.type === 'lobby' && !msg.inMatch)) {
      this.playing = false;
    }
    this.handler(msg);
    if (msg.type === 'match_start') this.lastSnapAt = this.lastAckAt = performance.now();
  }

  private connect(): void {
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${location.host}/ws`);
    ws.binaryType = 'arraybuffer'; // snapshots arrive binary
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      for (const m of this.outbox) ws.send(JSON.stringify(m));
      this.outbox = [];
      this.pingTimer = setInterval(() => this.send({ type: 'ping', t: performance.now() }), 500);
      const udp = new URLSearchParams(location.search).get('udp') !== '0';
      if (udp && typeof RTCPeerConnection !== 'undefined') this.send({ type: 'rtc_start' });
    };
    ws.onmessage = event => {
      if (this.ws !== ws) return;
      let msg: ServerMessage;
      try {
        msg = event.data instanceof ArrayBuffer ? decodeSnapshot(event.data) : JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.type === 'pong') {
        this.checkTransport(msg.t);
        const sample = performance.now() - msg.t;
        this.rtt = this.rtt === 0 ? sample : this.rtt * 0.7 + sample * 0.3;
        return;
      }
      if (msg.type === 'rtc_offer') { void this.answer(msg.sdp); return; }
      if (msg.type === 'rtc_ice') { void this.pc?.addIceCandidate({ candidate: msg.candidate, sdpMid: msg.mid }).catch(() => {}); return; }
      this.receive(msg);
    };
    ws.onclose = () => {
      // Leaving and immediately joining another room can open the new
      // socket before the old close callback runs.
      if (this.ws !== ws) return;
      this.disconnect();
      this.onClose?.();
    };
  }

  /** The server offered a data channel: accept it. If it never opens we just stay on the WebSocket. */
  private async answer(sdp: string): Promise<void> {
    this.closeRtc();
    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;
    pc.onicecandidate = e => {
      if (this.pc === pc && e.candidate?.candidate) this.send({ type: 'rtc_ice', candidate: e.candidate.candidate, mid: e.candidate.sdpMid ?? '0' });
    };
    pc.ondatachannel = e => {
      if (pc !== this.pc) return;
      const dc = e.channel;
      dc.binaryType = 'arraybuffer';
      dc.onmessage = ev => {
        if (!(ev.data instanceof ArrayBuffer)) return;
        let snap;
        try { snap = decodeSnapshot(ev.data); } catch { return; }
        if (this.dc === dc) this.receive(snap);
      };
      this.dc = dc;
    };
    pc.onconnectionstatechange = () => {
      if (pc === this.pc && (pc.connectionState === 'failed' || pc.connectionState === 'closed')) this.fallback();
    };
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp });
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      if (pc === this.pc) this.send({ type: 'rtc_answer', sdp: answer.sdp ?? '' });
    } catch {
      if (pc === this.pc) this.fallback();
    }
  }

  private closeRtc(): void {
    this.dc?.close();
    this.pc?.close();
    this.dc = null;
    this.pc = null;
  }

  disconnect(): void {
    const ws = this.ws;
    this.ws = null;
    this.outbox = [];
    this.playing = false;
    this.rtt = 0;
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    this.closeRtc();
    ws?.close();
  }
}
