"use client";
// Grabación de voz compatible con iPhone (Safari) y Android (Chrome).
// Graba con MediaRecorder y convierte a WAV mono 16 kHz, un formato que la IA entiende siempre.

export const MAX_SEGUNDOS = 120;

export interface Grabador {
  detener(): Promise<{ blob: Blob; segundos: number }>;
  cancelar(): void;
  nivel(): number; // 0..1, para animar el micrófono
}

export function puedeGrabar(): boolean {
  return typeof window !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";
}

function elegirTipo(): string {
  const tipos = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus", "audio/aac"];
  for (const t of tipos) {
    try {
      if (MediaRecorder.isTypeSupported(t)) return t;
    } catch {
      /* Safari viejo */
    }
  }
  return "";
}

export async function iniciarGrabacion(): Promise<Grabador> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  const tipo = elegirTipo();
  const rec = new MediaRecorder(stream, tipo ? { mimeType: tipo } : undefined);
  const partes: Blob[] = [];
  rec.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) partes.push(e.data);
  };
  const inicio = Date.now();
  rec.start(1000);

  // medidor de nivel
  let ctx: AudioContext | null = null;
  let analizador: AnalyserNode | null = null;
  const buf = new Uint8Array(256);
  try {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx = new AC();
    const src = ctx.createMediaStreamSource(stream);
    analizador = ctx.createAnalyser();
    analizador.fftSize = 256;
    src.connect(analizador);
  } catch {
    /* sin medidor */
  }

  const limpiar = () => {
    stream.getTracks().forEach((t) => t.stop());
    ctx?.close().catch(() => {});
  };

  return {
    nivel() {
      if (!analizador) return 0.3;
      analizador.getByteTimeDomainData(buf);
      let max = 0;
      for (const v of buf) max = Math.max(max, Math.abs(v - 128));
      return Math.min(1, max / 64);
    },
    cancelar() {
      try {
        rec.stop();
      } catch {}
      limpiar();
    },
    detener() {
      return new Promise((resolve, reject) => {
        rec.onstop = async () => {
          limpiar();
          const segundos = (Date.now() - inicio) / 1000;
          const original = new Blob(partes, { type: rec.mimeType || tipo || "audio/mp4" });
          try {
            resolve({ blob: await aWav16k(original), segundos });
          } catch {
            // si no se puede convertir, se manda el original
            if (original.size > 0) resolve({ blob: original, segundos });
            else reject(new Error("No se grabó audio"));
          }
        };
        try {
          rec.requestData?.();
          rec.stop();
        } catch (e) {
          reject(e);
        }
      });
    },
  };
}

async function aWav16k(blob: Blob): Promise<Blob> {
  const datos = await blob.arrayBuffer();
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AC();
  let audio: AudioBuffer;
  try {
    audio = await new Promise<AudioBuffer>((res, rej) => {
      const p = ctx.decodeAudioData(datos, res, rej);
      if (p && typeof p.then === "function") p.then(res, rej);
    });
  } finally {
    ctx.close().catch(() => {});
  }
  const destino = 16000;
  const frames = Math.max(1, Math.ceil(audio.duration * destino));
  const off = new OfflineAudioContext(1, frames, destino);
  const src = off.createBufferSource();
  src.buffer = audio;
  src.connect(off.destination);
  src.start(0);
  const render = await off.startRendering();
  return codificarWav(render.getChannelData(0), destino);
}

function codificarWav(muestras: Float32Array, frecuencia: number): Blob {
  const buffer = new ArrayBuffer(44 + muestras.length * 2);
  const v = new DataView(buffer);
  const esc = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  esc(0, "RIFF");
  v.setUint32(4, 36 + muestras.length * 2, true);
  esc(8, "WAVE");
  esc(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, frecuencia, true);
  v.setUint32(28, frecuencia * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  esc(36, "data");
  v.setUint32(40, muestras.length * 2, true);
  let o = 44;
  for (let i = 0; i < muestras.length; i++, o += 2) {
    const s = Math.max(-1, Math.min(1, muestras[i]));
    v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}
