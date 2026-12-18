import type { VoiceStatus } from "../fsm/voice-status";
import { buildRealtimeSessionUpdate } from "../voice-realtime-session";

export type RealtimeVoiceCallbacks = {
  onStatus: (status: VoiceStatus) => void;
  onInterim: (text: string | null) => void;
  onError: (message: string) => void;
  onClose: () => void;
};

export class RealtimeVoiceClient {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private localStream: MediaStream | null = null;
  private remoteAudio: HTMLAudioElement | null = null;
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private levelBuffer: Uint8Array<ArrayBuffer> | null = null;
  private stopped = false;
  private assistantDraft = "";

  constructor(
    private readonly sessionId: string,
    private readonly model: string,
    private readonly voice: string,
    private readonly callbacks: RealtimeVoiceCallbacks,
  ) {}

  async connect(): Promise<void> {
    if (this.stopped) return;
    if (typeof RTCPeerConnection === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      throw new Error("WebRTC audio is not supported in this browser");
    }

    this.localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (this.stopped) {
      this.stop();
      return;
    }

    const pc = new RTCPeerConnection();
    this.pc = pc;
    for (const track of this.localStream.getTracks()) {
      pc.addTrack(track, this.localStream);
    }

    const audioEl = document.createElement("audio");
    audioEl.autoplay = true;
    audioEl.setAttribute("playsinline", "true");
    this.remoteAudio = audioEl;

    pc.ontrack = (event) => {
      const stream = event.streams[0];
      if (!stream || this.stopped) return;
      audioEl.srcObject = stream;
      void audioEl.play().catch(() => {});
      try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          this.audioContext = new AudioCtx();
          const source = this.audioContext.createMediaStreamSource(stream);
          const analyser = this.audioContext.createAnalyser();
          analyser.fftSize = 256;
          source.connect(analyser);
          this.analyser = analyser;
          this.levelBuffer = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
        }
      } catch {}
    };

    pc.onconnectionstatechange = () => {
      if (this.stopped) return;
      if (pc.connectionState === "failed" || pc.connectionState === "disconnected" || pc.connectionState === "closed") {
        this.callbacks.onError("Realtime voice connection ended");
        this.stop();
      }
    };

    const dc = pc.createDataChannel("oai-events");
    this.dc = dc;
    dc.onopen = () => {
      if (this.stopped) return;
      this.sendEvent(buildRealtimeSessionUpdate(this.voice));
      this.callbacks.onStatus("listening");
    };
    dc.onmessage = (event) => {
      if (this.stopped || typeof event.data !== "string") return;
      this.handleServerEvent(event.data);
    };
    dc.onclose = () => {
      if (!this.stopped) this.callbacks.onClose();
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (!offer.sdp) throw new Error("Failed to create WebRTC SDP offer");

    const response = await fetch("/api/voice/realtime-sdp", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: this.sessionId,
        sdp: offer.sdp,
        model: this.model,
        voice: this.voice,
      }),
    });
    const body = (await response.json().catch(() => null)) as {
      ok?: boolean;
      result?: { answerSdp?: string };
      error?: { message?: string };
    } | null;
    if (!response.ok || !body?.ok || !body.result?.answerSdp) {
      throw new Error(body?.error?.message ?? `Realtime voice failed (HTTP ${response.status})`);
    }
    if (this.stopped) return;

    await pc.setRemoteDescription({ type: "answer", sdp: body.result.answerSdp });
    this.callbacks.onStatus("listening");
  }

  getOutputLevel(): number {
    if (!this.analyser || !this.levelBuffer) return 0;
    this.analyser.getByteTimeDomainData(this.levelBuffer);
    let sum = 0;
    for (let i = 0; i < this.levelBuffer.length; i += 1) {
      const normalized = (this.levelBuffer[i] - 128) / 128;
      sum += normalized * normalized;
    }
    return Math.sqrt(sum / this.levelBuffer.length);
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    try { this.dc?.close(); } catch {}
    try { this.pc?.close(); } catch {}
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        try { track.stop(); } catch {}
      }
    }
    if (this.remoteAudio) {
      try { this.remoteAudio.pause(); } catch {}
      this.remoteAudio.srcObject = null;
    }
    try { void this.audioContext?.close(); } catch {}
    this.dc = null;
    this.pc = null;
    this.localStream = null;
    this.remoteAudio = null;
    this.audioContext = null;
    this.analyser = null;
    this.levelBuffer = null;
  }

  private sendEvent(payload: unknown): void {
    if (this.stopped || this.dc?.readyState !== "open") return;
    this.dc.send(JSON.stringify(payload));
  }

  private handleServerEvent(raw: string): void {
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = typeof event.type === "string" ? event.type : "";
    if (type === "input_audio_buffer.speech_started") {
      this.assistantDraft = "";
      this.callbacks.onStatus("listening");
      this.callbacks.onInterim(null);
      return;
    }
    if (type === "conversation.item.input_audio_transcription.completed") {
      const transcript = typeof event.transcript === "string" ? event.transcript.trim() : "";
      if (transcript) this.callbacks.onInterim(transcript);
      return;
    }
    if (type === "response.audio_transcript.delta" || type === "response.output_audio_transcript.delta") {
      const delta = typeof event.delta === "string" ? event.delta : "";
      if (delta) {
        this.assistantDraft += delta;
        this.callbacks.onStatus("speaking");
        this.callbacks.onInterim(this.assistantDraft.trim());
      }
      return;
    }
    if (type === "output_audio_buffer.started" || type === "response.audio.delta" || type === "response.output_audio.delta") {
      this.callbacks.onStatus("speaking");
      return;
    }
    if (type === "output_audio_buffer.stopped" || type === "response.done") {
      this.assistantDraft = "";
      this.callbacks.onStatus("listening");
      return;
    }
    if (type === "response.function_call_arguments.done") {
      const name = typeof event.name === "string" ? event.name : "";
      const callId = typeof event.call_id === "string" ? event.call_id : "";
      const rawArgs = typeof event.arguments === "string" ? event.arguments : "{}";
      if (name === "ask_agent" && callId) {
        void this.runAskAgent(callId, rawArgs);
      }
      return;
    }
    if (type === "error") {
      const errObj = event.error as { message?: unknown } | undefined;
      const message = typeof errObj?.message === "string" ? errObj.message : "Realtime voice error";
      this.callbacks.onError(message);
    }
  }

  private async runAskAgent(callId: string, rawArgs: string): Promise<void> {
    let prompt = "";
    try {
      const parsed = JSON.parse(rawArgs) as { prompt?: unknown };
      prompt = typeof parsed.prompt === "string" ? parsed.prompt.trim() : "";
    } catch {
      prompt = "";
    }
    if (!prompt) {
      this.sendToolOutput(callId, "No prompt was provided.");
      return;
    }
    this.callbacks.onStatus("thinking");
    this.callbacks.onInterim("Working in session…");
    try {
      const response = await fetch("/api/voice/realtime-ask", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: this.sessionId, prompt }),
      });
      const body = (await response.json().catch(() => null)) as {
        ok?: boolean;
        result?: { text?: string };
        error?: { message?: string };
      } | null;
      const output = response.ok && body?.ok
        ? (body.result?.text?.trim() || "Done.")
        : (body?.error?.message ?? `Agent request failed (HTTP ${response.status})`);
      this.sendToolOutput(callId, output);
    } catch (error) {
      this.sendToolOutput(callId, error instanceof Error ? error.message : String(error));
    }
  }

  private sendToolOutput(callId: string, output: string): void {
    if (this.stopped) return;
    this.sendEvent({
      type: "conversation.item.create",
      item: {
        type: "function_call_output",
        call_id: callId,
        output,
      },
    });
    this.sendEvent({ type: "response.create" });
  }
}
