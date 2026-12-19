import React, { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { AnimatePresence, motion } from "framer-motion";
import {
  BookOpen, MessageCircle, FileText, UploadCloud, Trash2, Send,
  Sparkles, GraduationCap, User, X, Search, ChevronRight,
  CheckCircle2, AlertTriangle, Info, Menu, Database, PanelRightClose,
  ExternalLink, Leaf, MoreHorizontal, ShieldCheck, ShieldAlert
} from "lucide-react";
import "katex/dist/katex.min.css";
import "./App.css";
import { useRagChat } from "./hooks/useRagChat";

const API = import.meta.env.VITE_API_URL || "http://localhost:4444";

const welcomeMessage = {
  id: "welcome",
  sender: "assistant",
  text: "Hello! I'm your document assistant. Upload your notes, then ask questions to explore what's inside. I'll show the sources behind each answer so you can check the original context.",
  citations: [],
};

function formatFileSize(bytes = 0) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), 3);
  return `${(bytes / 1024 ** index).toFixed(1)} ${units[index]}`;
}

function FileGlyph({ name = "" }) {
  const ext = name.split(".").pop()?.toLowerCase();
  const glyph = ext === "pdf" ? "PDF" : ext === "docx" || ext === "doc" ? "DOC" : ext === "md" ? "MD" : "TXT";
  return <span className={`file-glyph file-glyph-${glyph.toLowerCase()}`}>{glyph}</span>;
}

// ─── Inline citation badge parser ────────────────────────────────────────────
// Splits text on [N] patterns and renders clickable badges linked to sources
function renderCitationBadges(text, citations, onBadgeClick) {
  if (typeof text !== 'string') return text;
  const parts = text.split(/(\[\d+\])/g);
  return parts.map((part, i) => {
    const match = part.match(/^\[(\d+)\]$/);
    if (match) {
      const num = parseInt(match[1], 10);
      const src = citations?.find(c => c.id === num);
      return (
        <button
          key={i}
          className="inline-citation-badge"
          title={src ? `${src.filename} · p.${src.page}` : `Source ${num}`}
          onClick={(e) => { e.stopPropagation(); if (src) onBadgeClick(src); }}
        >
          {num}
        </button>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

// ─── Groundedness indicator chip ─────────────────────────────────────────────
function GroundednessIndicator({ groundedness }) {
  if (!groundedness || groundedness.score < 0) return null;
  const isGrounded = groundedness.grounded;
  const pct = Math.round((groundedness.score || 0) * 100);
  return (
    <div className={`groundedness-chip ${isGrounded ? "grounded-ok" : "grounded-warn"}`}>
      {isGrounded ? <ShieldCheck size={13} /> : <ShieldAlert size={13} />}
      <span>{isGrounded ? "Grounded" : "Weak grounding"} · {pct}%</span>
      {groundedness.explanation && <small title={groundedness.explanation}>{groundedness.explanation}</small>}
    </div>
  );
}

export default function App() {
  const [documents, setDocuments] = useState([]);
  const [userId] = useState(() => {
    let id = localStorage.getItem('rag_user_id');
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem('rag_user_id', id);
    }
    return id;
  });

  // Pull streaming chat state and handlers from our custom hook
  const { messages, isGenerating, askQuestion, clearChat } = useRagChat();

  const [inputQuery, setInputQuery] = useState("");
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadStatusText, setUploadStatusText] = useState("Preparing upload");
  const [activeSourcePreview, setActiveSourcePreview] = useState(null);
  const [toast, setToast] = useState(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [rightPanelOpen, setRightPanelOpen] = useState(true);
  const [docSearch, setDocSearch] = useState("");
  const [activeTab, setActiveTab] = useState("documents");
  
  const chatScrollRef = useRef(null);
  const fileInputRef = useRef(null);
  const toastTimer = useRef(null);
  const saveTimerRef = useRef(null);

  // Debounced localStorage persistence (1s batch + beforeunload flush)
  useEffect(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      localStorage.setItem("chat_history", JSON.stringify(messages));
    }, 1000);
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [messages]);

  // Flush on page unload
  useEffect(() => {
    const flush = () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      localStorage.setItem("chat_history", JSON.stringify(messages));
    };
    window.addEventListener("beforeunload", flush);
    return () => window.removeEventListener("beforeunload", flush);
  }, [messages]);

  useEffect(() => {
    let cancelled = false;
    async function fetchDocuments() {
      try {
        const response = await fetch(`${API}/api/documents?userId=${userId}`);
        const data = await response.json();
        if (!cancelled && data.success) {
          const filenames = data.filenames || [];
          setDocuments(filenames.map((name, index) => ({
            id: `${name}-${index}`, name, size: "Indexed", chunks: "Stored in DB"
          })));
        }
      } catch (error) {
        console.error("Could not fetch documents from server", error);
      }
    }
    fetchDocuments();
    return () => { cancelled = true; };
  }, [userId]);

  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTo({ top: chatScrollRef.current.scrollHeight, behavior: "smooth" });
    }
  }, [messages, isGenerating]);

  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const notify = (message, type = "success") => {
    clearTimeout(toastTimer.current);
    setToast({ message, type });
    toastTimer.current = setTimeout(() => setToast(null), 3200);
  };

  const handleFileUpload = async (file) => {
    if (!file || isUploading) return;
    const allowed = /\.(pdf|txt|docx|md)$/i.test(file.name);
    if (!allowed) return notify("Please choose a PDF, TXT, DOCX, or Markdown file.", "error");
    if (file.size > 25 * 1024 * 1024) return notify("This file is larger than 25 MB.", "error");

    setIsUploading(true);
    setUploadProgress(12);
    setUploadStatusText("Uploading document…");
    const formData = new FormData();
    formData.append("file", file);
    formData.append("userId", userId);

    try {
      const response = await fetch(`${API}/api/upload`, { method: "POST", body: formData });
      setUploadProgress(72);
      setUploadStatusText("Indexing and storing chunks…");
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Upload failed");

      setUploadProgress(100);
      setDocuments((prev) => [
        { id: `${file.name}-${Date.now()}`, name: file.name, size: formatFileSize(file.size), chunks: "Indexed" },
        ...prev.filter((doc) => doc.name !== file.name),
      ]);
      notify(`"${file.name}" is ready to use.`);
    } catch (error) {
      console.error("Upload error:", error);
      notify(error.message || "Could not upload file.", "error");
    } finally {
      setTimeout(() => {
        setIsUploading(false);
        setUploadProgress(0);
      }, 450);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const removeDocument = async (id, filename) => {
    try {
      const response = await fetch(`${API}/api/documents/${encodeURIComponent(filename)}?userId=${userId}`, { method: "DELETE" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not delete document");
      setDocuments((prev) => prev.filter((doc) => doc.id !== id));
      notify("Document removed from your indexed sources.", "info");
    } catch (error) {
      notify(error.message || "Could not remove document.", "error");
    }
  };

  const handleUserSubmit = (event) => {
    event?.preventDefault();
    const question = inputQuery.trim();
    if (!question || isGenerating) return;
    if (documents.length === 0) {
      notify("Add a document first so I have something to search.", "error");
      return;
    }
    setInputQuery("");
    askQuestion(question, userId);
  };

  const handleClearChat = () => {
    clearChat(welcomeMessage);
    notify("Conversation cleared.", "info");
  };

  const filteredDocuments = documents.filter((doc) => doc.name.toLowerCase().includes(docSearch.toLowerCase()));

  return (
    <div className="app-shell">
      <div className="ambient ambient-one" />
      <div className="ambient ambient-two" />

      <AnimatePresence>
        {sidebarOpen && <motion.button className="mobile-scrim" aria-label="Close navigation" onClick={() => setSidebarOpen(false)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />}
      </AnimatePresence>

      <aside className={`left-sidebar ${sidebarOpen ? "sidebar-open" : ""}`}>
        <div className="brand-row">
          <div className="brand-mark"><BookOpen size={19} /></div>
          <div><div className="brand-name">DocMind <span>AI</span></div><div className="brand-subtitle">Your knowledge space</div></div>
          <button className="icon-button mobile-only" onClick={() => setSidebarOpen(false)} aria-label="Close menu"><X size={18} /></button>
        </div>

        <nav className="primary-nav" aria-label="Main navigation">
          <button className="nav-item nav-active"><MessageCircle size={17} /><span>Chat</span><span className="nav-key">⌘ 1</span></button>
        </nav>

        <div className="sidebar-section-title"><span>YOUR WORKSPACE</span><span className="tiny-dot" /></div>
        <button className="upload-card" onClick={() => fileInputRef.current?.click()} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); handleFileUpload(e.dataTransfer.files?.[0]); }}>
          <div className="upload-icon"><UploadCloud size={21} /></div>
          <strong>{isUploading ? "Adding your document…" : "Add documents"}</strong>
          <span>Drop a file here or browse</span>
          <small>PDF, DOCX, TXT, MD · up to 25 MB</small>
          <span className="browse-button">Browse files <ChevronRight size={14} /></span>
        </button>
        <input ref={fileInputRef} type="file" accept=".pdf,.txt,.docx,.md" hidden onChange={(e) => handleFileUpload(e.target.files?.[0])} />

        {isUploading && (
          <div className="upload-progress-card">
            <div className="progress-heading"><span>{uploadStatusText}</span><b>{uploadProgress}%</b></div>
            <div className="progress-track"><motion.div className="progress-fill" animate={{ width: `${uploadProgress}%` }} /></div>
          </div>
        )}

        <div id="document-library" className="documents-heading">
          <div><span className="sidebar-section-title-inline">YOUR SOURCES</span><span className="doc-count">{documents.length}</span></div>
          <button className="icon-button subtle" onClick={() => fileInputRef.current?.click()} title="Add document"><UploadCloud size={15} /></button>
        </div>
        <div className="document-list">
          {documents.length === 0 ? (
            <div className="empty-docs"><FileText size={22} /><p>Your library is empty.</p><span>Add notes to start exploring.</span></div>
          ) : documents.map((doc) => (
            <motion.div layout key={doc.id} className="document-row" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: -10 }}>
              <FileGlyph name={doc.name} />
              <div className="document-meta"><strong title={doc.name}>{doc.name}</strong><span>{doc.size} <i>·</i> {doc.chunks}</span></div>
              <button className="icon-button delete-doc" onClick={() => removeDocument(doc.id, doc.name)} aria-label={`Remove ${doc.name}`} title="Remove document"><Trash2 size={14} /></button>
            </motion.div>
          ))}
        </div>

        <div className="sidebar-bottom">
          <div className="db-status"><span className="status-pulse" /><div><strong>Vector store</strong><small>MongoDB Atlas</small></div><span className="ready-pill">Ready</span></div>
          <div className="sidebar-footnote"><Leaf size={13} /> A quieter place to think.</div>
        </div>
      </aside>

      <main className="chat-workspace">
        <header className="topbar">
          <div className="topbar-left">
            <button className="icon-button mobile-only" onClick={() => setSidebarOpen(true)} aria-label="Open menu"><Menu size={19} /></button>
            <div><div className="eyebrow">DOCUMENT WORKSPACE <span> / </span> CHAT</div><h1>Research desk</h1></div>
          </div>
          <div className="topbar-actions">
            <div className="context-pill"><span className="status-pulse" /> Sources connected</div>
            <button className="secondary-button" onClick={handleClearChat}><Trash2 size={14} /><span>Clear chat</span></button>
            <button className="icon-button panel-toggle" onClick={() => setRightPanelOpen((open) => !open)} title={rightPanelOpen ? "Hide details panel" : "Show details panel"}><PanelRightClose size={17} /></button>
          </div>
        </header>

        <section className="welcome-banner">
          <div className="welcome-copy">
            <span className="welcome-kicker">A LITTLE CLARITY, ONE QUESTION AT A TIME</span>
            <h2>Good to have you here.</h2>
            <p>Ask thoughtful questions. Find the details that matter in your documents.</p>
          </div>
          <div className="banner-illustration" aria-hidden="true"><div className="banner-sun" /><div className="banner-hill hill-back" /><div className="banner-hill hill-front" /><div className="banner-line" /></div>
        </section>

        <div className="chat-scroll" ref={chatScrollRef}>
          {messages.map((msg, index) => {
            const isUser = msg.sender === "user";
            return (
              <motion.article key={msg.id} className={`message-row ${isUser ? "message-user" : "message-assistant"}`} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.24, ease: "easeOut" }}>
                <div className={`avatar ${isUser ? "avatar-user" : "avatar-assistant"}`}>{isUser ? <User size={16} /> : <BookOpen size={16} />}</div>
                <div className="message-content">
                  <div className="message-author">{isUser ? "You" : "DocMind"} <span>{isUser ? "YOUR QUESTION" : "RESPONSE"}</span></div>
                  <div className={`message-bubble ${isUser ? "user-bubble" : "assistant-bubble"}`}>
                    {isUser ? <p className="user-text">{msg.text}</p> : (
                      <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]} components={{
                        h1: ({ ...props }) => <h1 className="md-heading" {...props} />,
                        h2: ({ ...props }) => <h2 className="md-heading" {...props} />,
                        h3: ({ ...props }) => <h3 className="md-heading" {...props} />,
                        ul: ({ ...props }) => <ul className="md-list" {...props} />,
                        ol: ({ ...props }) => <ol className="md-list ordered" {...props} />,
                        blockquote: ({ ...props }) => <blockquote className="md-quote" {...props} />,
                        table: ({ ...props }) => <div className="table-scroll"><table className="md-table" {...props} /></div>,
                        th: ({ ...props }) => <th className="md-th" {...props} />,
                        td: ({ ...props }) => <td className="md-td" {...props} />,
                        code: ({ inline, children, ...props }) => inline
                          ? <code className="md-inline-code" {...props}>{children}</code>
                          : <code className="md-code" {...props}>{children}</code>,
                        // Inline [N] citation badge parser — intercepts text nodes inside <p>
                        p: ({ children, ...props }) => (
                          <p className="md-paragraph" {...props}>
                            {React.Children.map(children, child =>
                              typeof child === 'string'
                                ? renderCitationBadges(child, msg.citations, setActiveSourcePreview)
                                : child
                            )}
                          </p>
                        ),
                        // Also intercept <li> for citations inside lists
                        li: ({ children, ...props }) => (
                          <li {...props}>
                            {React.Children.map(children, child =>
                              typeof child === 'string'
                                ? renderCitationBadges(child, msg.citations, setActiveSourcePreview)
                                : child
                            )}
                          </li>
                        ),
                      }}>{msg.text || (isGenerating && index === messages.length - 1 ? "Thinking through your sources…" : "")}</ReactMarkdown>
                    )}
                    {!isUser && isGenerating && index === messages.length - 1 && <span className="typing-indicator"><i /><i /><i /></span>}
                  </div>
                  {/* Citation source chips */}
                  {!!msg.citations?.length && (
                    <div className="citation-area">
                      <div className="citation-label"><BookOpen size={13} /> SOURCES USED</div>
                      <div className="citation-list">
                        {msg.citations.map((src, i) => (
                          <button className="citation-chip" key={`${src.id ?? i}-${src.filename}`} onClick={() => { setActiveSourcePreview(src); setActiveTab("preview"); }}>
                            <span className="citation-number">{src.id ?? i + 1}</span><span>{src.filename || "Source document"}{src.page ? ` · p. ${src.page}` : ""}</span><ExternalLink size={11} />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {/* Groundedness verification indicator */}
                  {!isUser && msg.groundedness && <GroundednessIndicator groundedness={msg.groundedness} />}
                </div>
              </motion.article>
            );
          })}

          {messages.length === 1 && (
            <div className="suggestion-section">
              <div className="suggestion-label">A PLACE TO START</div>
              <div className="suggestion-grid">
                <button className="suggestion-card" onClick={() => setInputQuery("Summarize the main points of my uploaded documents.")}><span className="suggestion-icon icon-lilac"><Sparkles size={17} /></span><span><strong>Summarize my documents</strong><small>Get the main ideas at a glance</small></span><ChevronRight size={16} /></button>
                <button className="suggestion-card" onClick={() => setInputQuery("Explain the key technical concepts like I am a beginner.")}><span className="suggestion-icon icon-sage"><GraduationCap size={18} /></span><span><strong>Explain a concept</strong><small>Make a tricky topic feel simple</small></span><ChevronRight size={16} /></button>
              </div>
            </div>
          )}
        </div>

        <footer className="composer-wrap">
          <form className="composer" onSubmit={handleUserSubmit}>
            <div className="composer-topline"><span><span className="composer-dot" /> ASK YOUR DOCUMENTS</span><span>SHIFT + ENTER FOR A NEW LINE</span></div>
            <textarea value={inputQuery} onChange={(e) => setInputQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleUserSubmit(e); } }} placeholder="What would you like to understand?" rows={2} />
            <div className="composer-bottom"><span className="composer-hint"><Database size={13} /> Answers grounded in your indexed sources</span><button className="send-button" type="submit" disabled={isGenerating || !inputQuery.trim()}><span>{isGenerating ? "Working…" : "Ask question"}</span><Send size={15} /></button></div>
          </form>
          <div className="footer-note">Your documents stay at the center of the conversation.</div>
        </footer>
      </main>

      <AnimatePresence initial={false}>
        {rightPanelOpen && (
          <motion.aside className="right-panel" initial={{ opacity: 0, x: 18, width: 0 }} animate={{ opacity: 1, x: 0, width: 304 }} exit={{ opacity: 0, x: 18, width: 0 }} transition={{ duration: 0.22, ease: "easeOut" }}>
            <div className="right-panel-header"><div><span className="eyebrow">LIBRARY</span><h2>Your sources</h2></div><button className="icon-button" onClick={() => setRightPanelOpen(false)} aria-label="Hide sources panel"><X size={17} /></button></div>
            <div className="panel-tabs"><button className={activeTab === "documents" ? "tab-active" : ""} onClick={() => setActiveTab("documents")}>Documents <span>{documents.length}</span></button><button className={activeTab === "preview" ? "tab-active" : ""} onClick={() => setActiveTab("preview")}>Source preview</button></div>
            {activeTab === "documents" ? (
              <>
                <label className="doc-search"><Search size={15} /><input value={docSearch} onChange={(e) => setDocSearch(e.target.value)} placeholder="Search your library" /></label>
                <div className="right-doc-list">
                  {filteredDocuments.length ? filteredDocuments.map((doc) => (
                    <button key={doc.id} className="right-doc-row" onClick={() => { setActiveSourcePreview({ filename: doc.name, page: "—", snippet: "Choose a citation from an answer to inspect the retrieved text for this document." }); setActiveTab("preview"); }}>
                      <FileGlyph name={doc.name} /><span className="right-doc-meta"><strong>{doc.name}</strong><small>{doc.size} <i>·</i> {doc.chunks}</small></span><ChevronRight size={15} />
                    </button>
                  )) : <div className="panel-empty">No matching documents found.</div>}
                </div>
                <div className="stats-heading">WORKSPACE STATUS</div>
                <div className="stats-grid"><div className="stat-card"><span>Indexed files</span><strong>{documents.length.toString().padStart(2, "0")}</strong></div><div className="stat-card"><span>Conversation</span><strong>{Math.max(0, messages.filter((m) => m.sender === "user").length)}</strong></div></div>
                <div className="index-note"><div className="index-note-icon"><CheckCircle2 size={16} /></div><div><strong>Vector search connected</strong><span>MongoDB Atlas · status from your app</span></div></div>
              </>
            ) : (
              <div className="preview-panel-content">
                {activeSourcePreview ? <>
                  <div className="preview-document-heading"><FileGlyph name={activeSourcePreview.filename} /><div><strong>{activeSourcePreview.filename}</strong><small>Retrieved source detail</small></div></div>
                  <div className="preview-label">INDEXED LOCATION</div><div className="preview-location">Page {activeSourcePreview.page || "—"} <span>·</span> Chunk match</div>
                  <div className="preview-label">RETRIEVED TEXT SNIPPET</div><blockquote className="source-snippet">"{activeSourcePreview.snippet || "No snippet was provided by the backend for this source."}"</blockquote>
                  <div className="preview-verification"><CheckCircle2 size={15} /> Source metadata returned by your RAG API</div>
                </> : <div className="panel-empty large"><BookOpen size={24} /><strong>No source selected yet</strong><span>Click a citation beneath an answer to inspect its retrieved text.</span></div>}
              </div>
            )}
            <div className="right-panel-footer"><span className="status-pulse" /> <span>Built around your documents</span><MoreHorizontal size={15} /></div>
          </motion.aside>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {activeSourcePreview && (
          <motion.div className="source-mobile-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setActiveSourcePreview(null)}>
            <motion.div className="source-mobile-card" initial={{ y: 30, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }} onClick={(e) => e.stopPropagation()}>
              <div className="source-mobile-heading"><div><span className="eyebrow">SOURCE LINEAGE</span><h3>{activeSourcePreview.filename}</h3></div><button className="icon-button" onClick={() => setActiveSourcePreview(null)}><X size={17} /></button></div>
              <div className="preview-label">INDEXED LOCATION</div><p className="preview-location">Page {activeSourcePreview.page || "—"} <span>·</span> Chunk match</p>
              <div className="preview-label">RETRIEVED TEXT SNIPPET</div><blockquote className="source-snippet">"{activeSourcePreview.snippet || "No snippet was provided by the backend for this source."}"</blockquote>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {toast && <motion.div className={`toast toast-${toast.type}`} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }}><span className="toast-icon">{toast.type === "error" ? <AlertTriangle size={16} /> : toast.type === "info" ? <Info size={16} /> : <CheckCircle2 size={16} />}</span>{toast.message}</motion.div>}
      </AnimatePresence>
    </div>
  );
}
