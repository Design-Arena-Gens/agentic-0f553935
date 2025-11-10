"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

type Urgency = 'urgent' | 'not_urgent';
type Importance = 'important' | 'not_important';

type Task = {
  id: string;
  title: string;
  urgency: Urgency;
  importance: Importance;
  createdAt: string;
  completed: boolean;
};

type KCSChunk = {
  id: string;
  chunkIndex: number;
  totalChunks: number;
  text: string;
  source: string; // manual | filename
  createdAt: string;
  startChar: number;
  endChar: number;
  hash: string;
};

function uid(prefix = ''): string {
  return prefix + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

async function sha256(message: string): Promise<string> {
  if (typeof window !== 'undefined' && window.crypto && window.crypto.subtle) {
    const enc = new TextEncoder();
    const data = enc.encode(message);
    const hash = await window.crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hash))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Fallback simple hash (non-crypto, only for environments missing subtle)
  let h = 0;
  for (let i = 0; i < message.length; i++) {
    h = (h << 5) - h + message.charCodeAt(i);
    h |= 0;
  }
  return `f${(h >>> 0).toString(16)}`;
}

function chunkText(text: string, chunkSize = 1200, overlap = 120): { chunks: string[]; ranges: [number, number][] } {
  const cleaned = text.replace(/\r\n/g, '\n');
  const parts: string[] = [];
  const ranges: [number, number][] = [];
  let i = 0;
  while (i < cleaned.length) {
    const end = Math.min(i + chunkSize, cleaned.length);
    const slice = cleaned.slice(i, end);
    parts.push(slice);
    ranges.push([i, end]);
    if (end === cleaned.length) break;
    i = end - overlap;
    if (i < 0) i = 0;
  }
  return { chunks: parts, ranges };
}

function download(filename: string, content: string, mime = 'text/plain') {
  const blob = new Blob([content], { type: mime + ';charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function useLocalStorage<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {}
  }, [key, value]);
  return [value, setValue] as const;
}

export default function Page() {
  // Tasks state
  const [tasks, setTasks] = useLocalStorage<Task[]>('tasks', []);
  const [title, setTitle] = useState('');
  const [urgency, setUrgency] = useState<Urgency>('urgent');
  const [importance, setImportance] = useState<Importance>('important');

  // IR/KCS state
  const [ir, setIr] = useLocalStorage<string>('ir_text', '');
  const [kcs, setKcs] = useLocalStorage<string>('kcs_text', '');
  const [kcsExportFormat, setKcsExportFormat] = useLocalStorage<'json' | 'jsonl'>('kcs_format', 'json');
  const [chunkSize, setChunkSize] = useLocalStorage<number>('kcs_chunk_size', 1200);
  const [overlap, setOverlap] = useLocalStorage<number>('kcs_overlap', 120);
  const kcsFileRef = useRef<HTMLInputElement | null>(null);
  const irFileRef = useRef<HTMLInputElement | null>(null);

  const addTask = useCallback(() => {
    if (!title.trim()) return;
    const t: Task = {
      id: uid('t_'),
      title: title.trim(),
      urgency,
      importance,
      createdAt: new Date().toISOString(),
      completed: false,
    };
    setTasks((prev) => [t, ...prev]);
    setTitle('');
  }, [title, urgency, importance, setTasks]);

  const completeTask = (id: string) =>
    setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, completed: !t.completed } : t)));
  const removeTask = (id: string) => setTasks((prev) => prev.filter((t) => t.id !== id));

  const quadrants = useMemo(() => {
    const q1 = tasks.filter((t) => t.urgency === 'urgent' && t.importance === 'important');
    const q2 = tasks.filter((t) => t.urgency === 'not_urgent' && t.importance === 'important');
    const q3 = tasks.filter((t) => t.urgency === 'urgent' && t.importance === 'not_important');
    const q4 = tasks.filter((t) => t.urgency === 'not_urgent' && t.importance === 'not_important');
    return { q1, q2, q3, q4 };
  }, [tasks]);

  const exportTasks = () => {
    const content = JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), tasks }, null, 2);
    download('tasks.json', content, 'application/json');
  };

  const handleIRUpload = async (file: File) => {
    const text = await file.text();
    setIr((prev) => (prev ? prev + '\n\n' + text : text));
  };

  const handleKCSUpload = async (file: File) => {
    if (file.name.endsWith('.json')) {
      try {
        const parsed = JSON.parse(await file.text());
        const text = typeof parsed === 'string' ? parsed : JSON.stringify(parsed, null, 2);
        setKcs((prev) => (prev ? prev + '\n\n' + text : text));
        return;
      } catch {
        // Fall through to raw text
      }
    }
    const text = await file.text();
    setKcs((prev) => (prev ? prev + '\n\n' + text : text));
  };

  const exportIRAsMarkdown = () => {
    const header = '# Instructional Ruleset (IR)\n\n';
    const body = ir.trim() || '(empty)';
    const content = header + body + '\n';
    download('instructional-ruleset.md', content, 'text/markdown');
  };

  const exportKCS = async () => {
    const { chunks, ranges } = chunkText(kcs, chunkSize, overlap);
    const createdAt = new Date().toISOString();
    const processed: KCSChunk[] = [];
    for (let i = 0; i < chunks.length; i++) {
      const text = chunks[i];
      const [startChar, endChar] = ranges[i];
      const id = uid('kcs_');
      const hash = await sha256(text);
      processed.push({
        id,
        chunkIndex: i,
        totalChunks: chunks.length,
        text,
        source: 'manual',
        createdAt,
        startChar,
        endChar,
        hash,
      });
    }
    if (kcsExportFormat === 'jsonl') {
      const lines = processed.map((o) => JSON.stringify(o)).join('\n');
      download('kcs.jsonl', lines, 'application/jsonl');
    } else {
      const content = JSON.stringify({ version: 1, createdAt, chunks: processed }, null, 2);
      download('kcs.json', content, 'application/json');
    }
  };

  return (
    <div className="container">
      <div className="header">
        <div className="title">Eisenhower Matrix + Gemini Gem / Custom GPT Blueprint Organizer</div>
        <div className="row">
          <button className="ghost" onClick={exportTasks}>Export Tasks</button>
        </div>
      </div>

      <div className="section">
        <h2>Eisenhower Matrix Task Tracker</h2>
        <div className="row" style={{ marginBottom: 10 }}>
          <input
            className="input"
            placeholder="Type a task..."
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <div className="toggle">
            <span className="label">Urgency</span>
            <select value={urgency} onChange={(e) => setUrgency(e.target.value as Urgency)}>
              <option value="urgent">Urgent</option>
              <option value="not_urgent">Not Urgent</option>
            </select>
          </div>
          <div className="toggle">
            <span className="label">Importance</span>
            <select value={importance} onChange={(e) => setImportance(e.target.value as Importance)}>
              <option value="important">Important</option>
              <option value="not_important">Not Important</option>
            </select>
          </div>
          <button onClick={addTask}>Add Task</button>
        </div>

        <div className="matrix">
          <div className="quad" style={{ borderColor: 'color-mix(in oklab, var(--q1) 40%, var(--border))' }}>
            <h3>
              <span className="badge q1">Do First (Urgent + Important)</span>
            </h3>
            {quadrants.q1.map((t) => (
              <div key={t.id} className="task">
                <div>
                  <div className="title">{t.title}</div>
                  <div className="small">Created {new Date(t.createdAt).toLocaleString()}</div>
                </div>
                <div className="controls">
                  <button className="ghost" onClick={() => completeTask(t.id)}>
                    {t.completed ? 'Undo' : 'Done'}
                  </button>
                  <button className="ghost" onClick={() => removeTask(t.id)}>Remove</button>
                </div>
              </div>
            ))}
          </div>

          <div className="quad" style={{ borderColor: 'color-mix(in oklab, var(--q3) 40%, var(--border))' }}>
            <h3>
              <span className="badge q3">Delegate (Urgent + Not Important)</span>
            </h3>
            {quadrants.q3.map((t) => (
              <div key={t.id} className="task">
                <div>
                  <div className="title">{t.title}</div>
                  <div className="small">Created {new Date(t.createdAt).toLocaleString()}</div>
                </div>
                <div className="controls">
                  <button className="ghost" onClick={() => completeTask(t.id)}>
                    {t.completed ? 'Undo' : 'Done'}
                  </button>
                  <button className="ghost" onClick={() => removeTask(t.id)}>Remove</button>
                </div>
              </div>
            ))}
          </div>

          <div className="quad" style={{ borderColor: 'color-mix(in oklab, var(--q2) 40%, var(--border))' }}>
            <h3>
              <span className="badge q2">Schedule (Not Urgent + Important)</span>
            </h3>
            {quadrants.q2.map((t) => (
              <div key={t.id} className="task">
                <div>
                  <div className="title">{t.title}</div>
                  <div className="small">Created {new Date(t.createdAt).toLocaleString()}</div>
                </div>
                <div className="controls">
                  <button className="ghost" onClick={() => completeTask(t.id)}>
                    {t.completed ? 'Undo' : 'Done'}
                  </button>
                  <button className="ghost" onClick={() => removeTask(t.id)}>Remove</button>
                </div>
              </div>
            ))}
          </div>

          <div className="quad" style={{ borderColor: 'color-mix(in oklab, var(--q4) 40%, var(--border))' }}>
            <h3>
              <span className="badge q4">Eliminate (Not Urgent + Not Important)</span>
            </h3>
            {quadrants.q4.map((t) => (
              <div key={t.id} className="task">
                <div>
                  <div className="title">{t.title}</div>
                  <div className="small">Created {new Date(t.createdAt).toLocaleString()}</div>
                </div>
                <div className="controls">
                  <button className="ghost" onClick={() => completeTask(t.id)}>
                    {t.completed ? 'Undo' : 'Done'}
                  </button>
                  <button className="ghost" onClick={() => removeTask(t.id)}>Remove</button>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="footer">Tasks are saved locally in your browser.</div>
      </div>

      <div className="section">
        <h2>Gemini Gem / Custom GPT Blueprint Organizer</h2>
        <div className="grid-2">
          <div>
            <h3 className="small" style={{ margin: 0 }}>Instructional Ruleset (IR)</h3>
            <div className="small" style={{ marginBottom: 8 }}>Raw text is saved and exported as Markdown.</div>
            <textarea rows={12} value={ir} onChange={(e) => setIr(e.target.value)} placeholder="Paste or write your IR here (persona, behavior, constraints)..." />
            <div className="row" style={{ marginTop: 8 }}>
              <input ref={irFileRef} type="file" accept=".txt,.md" style={{ display: 'none' }} onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleIRUpload(f);
                if (irFileRef.current) irFileRef.current.value = '';
              }} />
              <button className="ghost" onClick={() => irFileRef.current?.click()}>Upload .txt/.md</button>
              <button onClick={exportIRAsMarkdown}>Export Markdown</button>
            </div>
          </div>

          <div>
            <h3 className="small" style={{ margin: 0 }}>Knowledge Compendium Synthesis (KCS)</h3>
            <div className="small" style={{ marginBottom: 8 }}>Will be chunked and exported as JSON or JSONL with metadata.</div>
            <textarea rows={12} value={kcs} onChange={(e) => setKcs(e.target.value)} placeholder="Paste or write your knowledge base here..." />
            <div className="kv" style={{ marginTop: 8 }}>
              <span className="label">Chunk size (chars)</span>
              <input className="input" type="number" value={chunkSize} min={200} max={8000} onChange={(e) => setChunkSize(parseInt(e.target.value || '1200', 10))} />
              <span className="label">Overlap (chars)</span>
              <input className="input" type="number" value={overlap} min={0} max={2000} onChange={(e) => setOverlap(parseInt(e.target.value || '120', 10))} />
              <span className="label">Export format</span>
              <select value={kcsExportFormat} onChange={(e) => setKcsExportFormat(e.target.value as 'json' | 'jsonl')}>
                <option value="json">JSON</option>
                <option value="jsonl">JSONL</option>
              </select>
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <input ref={kcsFileRef} type="file" accept=".txt,.md,.json" style={{ display: 'none' }} onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleKCSUpload(f);
                if (kcsFileRef.current) kcsFileRef.current.value = '';
              }} />
              <button className="ghost" onClick={() => kcsFileRef.current?.click()}>Upload .txt/.md/.json</button>
              <button onClick={exportKCS}>Export {kcsExportFormat.toUpperCase()}</button>
            </div>
          </div>
        </div>
        <hr className="sep" />
        <div className="small">IR is converted to Markdown only. KCS is chunked with metadata (id, index, total, source, createdAt, start/end chars, hash) and exported as JSON/JSONL.</div>
      </div>
    </div>
  );
}
