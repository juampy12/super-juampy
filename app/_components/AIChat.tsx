"use client";
// Fase 5: el asistente se abre desde el botón de la barra superior (evento
// "sj:ai-toggle"). Misma API (/api/ai/assistant), mismo aviso proactivo y los
// mismos permisos de antes: solo cambia dónde está el botón. No hace consultas nuevas.
import { useState, useRef, useEffect } from "react";
import ReactMarkdown from "react-markdown";
import { useProactiveAlert } from "@/lib/useProactiveAlert";
import Icon from "@/app/_components/ui/Icon";

type Message = { role: "user" | "assistant"; content: string };

export default function AIChat() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([
    { role: "assistant", content: "¡Hola! Soy el asistente de Super Juampy. ¿En qué te ayudo?" },
  ]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const proactiveInjected = useRef(false);
  const { message: proactiveMsg, clear: clearProactive } = useProactiveAlert();

  // Botón de la barra superior.
  useEffect(() => {
    const toggle = () => setOpen((v) => !v);
    window.addEventListener("sj:ai-toggle", toggle);
    return () => window.removeEventListener("sj:ai-toggle", toggle);
  }, []);

  // Punto de aviso en el botón mientras haya un aviso sin leer.
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("sj:ai-alert", { detail: Boolean(proactiveMsg) && !proactiveInjected.current }));
  }, [proactiveMsg, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [messages, open]);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 50);
  }, [open]);

  useEffect(() => {
    if (!open || !proactiveMsg || proactiveInjected.current) return;
    proactiveInjected.current = true;
    setMessages((prev) => [...prev, { role: "assistant", content: proactiveMsg }]);
    clearProactive();
  }, [open, proactiveMsg, clearProactive]);

  async function send(question: string) {
    if (!question.trim() || loading) return;
    setMessages(prev => [...prev, { role: "user", content: question }]);
    setInput("");
    setLoading(true);
    try {
      const history = messages.slice(-10); // últimos 10 mensajes como contexto
      const res = await fetch("/api/ai/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, history }),
      });
      const json = await res.json();
      setMessages(prev => [...prev, {
        role: "assistant",
        content: json.response ?? json.error ?? "Error al procesar.",
      }]);
    } catch {
      setMessages(prev => [...prev, { role: "assistant", content: "Error de conexión." }]);
    } finally {
      setLoading(false);
    }
  }

  if (!open) return null;

  return (
    <section className="sj-ai hidden sm:flex" role="dialog" aria-label="Asistente">
      <div className="sj-ai-h">
        <Icon name="message-circle" size={18} className="text-[#1A5FA8]" />
        <span>Asistente</span>
        <button type="button" onClick={() => setOpen(false)} className="sj-top-btn ml-auto" style={{ width: 32, height: 32, padding: 0, justifyContent: "center" }} aria-label="Cerrar el asistente">
          <Icon name="x" size={16} />
        </button>
      </div>
      <div className="sj-ai-msgs" aria-live="polite">
        {messages.map((msg, i) => (
          <div key={i} className={`sj-ai-msg ${msg.role === "user" ? "is-user" : "is-bot"}`}>
            {msg.role === "assistant" ? <ReactMarkdown>{msg.content}</ReactMarkdown> : msg.content}
          </div>
        ))}
        {loading && <div className="sj-ai-msg is-bot text-[#5B6470]">Pensando…</div>}
        <div ref={bottomRef} />
      </div>
      <div className="sj-ai-f">
        <input
          ref={inputRef}
          className="flex-1 border border-[#DADDE2] rounded-md px-3 py-2 text-sm"
          placeholder="Preguntá algo…"
          aria-label="Pregunta para el asistente"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(input); } }}
          disabled={loading}
        />
        <button type="button" onClick={() => void send(input)} disabled={loading || !input.trim()} className="sj-btn sj-btn-prim">
          Enviar
        </button>
      </div>
    </section>
  );
}
