import { useState } from 'react';

const API = import.meta.env.VITE_API_URL || "http://localhost:4444";

export function useRagChat() {
  const [messages, setMessages] = useState(() => {
    try {
      const saved = localStorage.getItem("chat_history");
      return saved ? JSON.parse(saved) : [{
        id: "welcome",
        sender: "assistant",
        text: "Hello! I'm your document assistant. Upload your notes, then ask questions to explore what's inside. I'll show the sources behind each answer so you can check the original context.",
        citations: [],
      }];
    } catch {
      return [{
        id: "welcome",
        sender: "assistant",
        text: "Hello! I'm your document assistant. Upload your notes, then ask questions to explore what's inside. I'll show the sources behind each answer so you can check the original context.",
        citations: [],
      }];
    }
  });
  
  const [isGenerating, setIsGenerating] = useState(false);

  const askQuestion = async (question, userId) => {
    setIsGenerating(true);
    const assistantMsgId = `assistant-${Date.now()}`;
    
    setMessages((prev) => [
      ...prev,
      { id: `user-${Date.now()}`, sender: "user", text: question, citations: [] },
      { id: assistantMsgId, sender: "assistant", text: "", citations: [], groundedness: null }
    ]);

    try {
      const response = await fetch(`${API}/api/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, userId }),
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || "The server could not generate an answer.");
      }
      if (!response.body) throw new Error("Streaming is not supported by this response.");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let answer = "";
      let citations = [];
      let groundedness = null;

      while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop() || "";

        for (const event of events) {
          const line = event.split(/\r?\n/).find((item) => item.startsWith("data:"));
          if (!line) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;

          try {
            const parsed = JSON.parse(payload);

            // FIXED: key is "sources" — matches backend SSE
            if (parsed.type === "metadata" && Array.isArray(parsed.sources)) {
              citations = parsed.sources.map((src, i) => ({
                id: src.citationId || i + 1,
                filename: src.filename,
                page: src.pageNumber,
                snippet: src.text,
              }));
            }
            else if (parsed.type === "text" || typeof parsed.text === "string") {
              answer += parsed.text || "";
            }
            // NEW: Groundedness verification event
            else if (parsed.type === "groundedness") {
              groundedness = {
                score: parsed.score,
                grounded: parsed.grounded,
                explanation: parsed.explanation,
              };
            }

            setMessages((prev) => prev.map((msg) => msg.id === assistantMsgId
              ? { ...msg, text: answer, citations: [...citations], groundedness }
              : msg));
          } catch {
            // Ignore incomplete JSON chunks until fully buffered
          }
        }
        if (done) break;
      }
    } catch (error) {
      console.error("Chat error:", error);
      setMessages((prev) => prev.map((msg) => msg.id === assistantMsgId
        ? { ...msg, text: `I couldn't complete that request. ${error.message}` }
        : msg));
    } finally {
      setIsGenerating(false);
    }
  };

  const clearChat = (welcomeMsg) => {
    setMessages([welcomeMsg]);
    localStorage.removeItem("chat_history");
  };

  return { messages, setMessages, isGenerating, askQuestion, clearChat };
}
