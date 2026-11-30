import {
  ACCIDENTAL_GLYPH,
  Accidental,
  AppState,
  EditOutcome,
  Note,
  NoteAnalysis,
  NoteInput,
  NoteName,
  accidentalLabel,
  analyzeNotes,
  appendNote,
  applyAccidentalEdit,
  buildTieChains,
  noteLabel,
  pitchLabel,
  removeLastNote,
  replaceScore,
  toggleVerified,
  validateInput,
} from './domain';
import {
  UndoEntry,
  accidentalUndoEntry,
  applyUndoEntry,
} from './history';

const NAMES: NoteName[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const STORAGE_KEY = 'score-proofreader-v1';

type Message = { kind: 'info' | 'error' | 'success'; text: string };

const SAMPLE: NoteInput[] = [
  { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
  { measure: 1, name: 'C', octave: 4, accidental: null, continuation: true },
  { measure: 1, name: 'E', octave: 4, accidental: null, continuation: false },
  { measure: 2, name: 'C', octave: 4, accidental: null, continuation: false },
  { measure: 2, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
  { measure: 2, name: 'C', octave: 4, accidental: null, continuation: true },
  { measure: 2, name: 'G', octave: 4, accidental: null, continuation: false },
];

/**
 * 读回浏览器里已保存的谱。旧版直接写入 {notes, verified}，
 * 这里逐字段校验并补默认值，损坏的条目跳过，保证旧谱仍可继续校订。
 */
function sanitizeStored(raw: unknown): AppState | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as { notes?: unknown; verified?: unknown };
  if (!Array.isArray(data.notes)) return null;

  const names = new Set<string>(NAMES);
  const notes: Note[] = [];
  const ids = new Set<string>();
  for (const item of data.notes) {
    if (!item || typeof item !== 'object') continue;
    const source = item as Record<string, unknown>;
    if (typeof source.name !== 'string' || !names.has(source.name)) continue;
    const measure = Number(source.measure);
    const octave = Number(source.octave);
    if (!Number.isInteger(measure) || measure < 1) continue;
    if (!Number.isInteger(octave) || octave < 0 || octave > 9) continue;

    const rawAccidental = source.accidental;
    const accidental: Accidental | null =
      rawAccidental === 'sharp' || rawAccidental === 'flat' || rawAccidental === 'natural'
        ? rawAccidental
        : null;
    const continuation = source.continuation === true;

    let id = typeof source.id === 'string' && source.id ? source.id : '';
    if (!id || ids.has(id)) {
      id = `n${notes.length + 1}-${Math.random().toString(36).slice(2, 8)}`;
    }
    ids.add(id);
    notes.push({
      id,
      measure,
      name: source.name as NoteName,
      octave,
      accidental: continuation ? null : accidental,
      continuation,
    });
  }

  const verified: Record<string, boolean> = {};
  if (data.verified && typeof data.verified === 'object') {
    for (const [id, value] of Object.entries(data.verified)) {
      if (value === true && ids.has(id)) verified[id] = true;
    }
  }
  return { notes, verified };
}

function loadInitial(): AppState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const state = sanitizeStored(JSON.parse(raw));
      if (state) return state;
    }
  } catch {
    // 存储损坏时退回空谱。
  }
  return { notes: [], verified: {} };
}

interface CommitOptions {
  entry?: UndoEntry;
  selectedId?: string | null;
  message?: Message | null;
  keepHistory?: boolean;
}

/** 不依赖 DOM 的校订核心：改号、撤销与持久化共用同一份状态与撤销栈。 */
export interface ScoreController {
  getState(): AppState;
  getSelectedId(): string | null;
  getMessage(): Message | null;
  getHistorySize(): number;
  select(noteId: string | null): void;
  addNote(input: NoteInput): { ok: boolean; errors: string[] };
  removeLast(): void;
  clear(): void;
  loadSample(): void;
  editAccidental(noteId: string, accidental: Accidental | null): EditOutcome;
  toggleVerified(noteId: string): void;
  undo(): boolean;
  /** 撤销栈（只含实际改动），便于测试与计量。 */
  getHistory(): readonly UndoEntry[];
}

export function createController(
  initial: AppState,
  options: { persist?: (state: AppState) => void } = {},
): ScoreController {
  // 撤销栈只保存每步的实际改动（见 history.ts），不再保存整份谱面快照。
  let history: UndoEntry[] = [];
  let current: AppState = initial;
  let selectedId: string | null = null;
  let message: Message | null = null;
  const notify = options.persist ?? (() => {});

  const commit = (next: AppState, opts: CommitOptions = {}) => {
    if (opts.keepHistory === false) history = [];
    if (opts.entry) history.push(opts.entry);
    current = next;
    if (opts.selectedId !== undefined) selectedId = opts.selectedId;
    if (opts.message !== undefined) message = opts.message;
    notify(current);
  };

  return {
    getState: () => current,
    getSelectedId: () => selectedId,
    getMessage: () => message,
    getHistorySize: () => history.length,
    getHistory: () => history,

    select(noteId) {
      commit(current, { selectedId: noteId, message: null });
    },

    addNote(input) {
      const validation = validateInput(input, current.notes);
      if (!validation.valid) return { ok: false, errors: validation.errors };
      const index = current.notes.length;
      const next = appendNote(current, input);
      const noteId = next.notes[index].id;
      commit(next, { entry: { kind: 'append', index, noteId }, message: null });
      return { ok: true, errors: [] };
    },

    removeLast() {
      if (current.notes.length === 0) return;
      const index = current.notes.length - 1;
      const removed = current.notes[index];
      const next = removeLastNote(current);
      const nextSelected =
        selectedId && !next.notes.some((n) => n.id === selectedId) ? null : selectedId;
      commit(next, {
        entry: {
          kind: 'remove-last',
          index,
          note: { ...removed },
          verified: !!current.verified[removed.id],
        },
        selectedId: nextSelected,
        message: null,
      });
    },

    clear() {
      commit({ notes: [], verified: {} }, { keepHistory: false, selectedId: null, message: null });
    },

    loadSample() {
      commit(replaceScore(SAMPLE), {
        keepHistory: false,
        selectedId: null,
        message: { kind: 'info', text: '已载入示例谱。' },
      });
    },

    editAccidental(noteId, accidental) {
      const outcome = applyAccidentalEdit(current, noteId, accidental);
      if (!outcome.ok) {
        // 被已校定保护拦下的改动不入撤销栈，撤销一步直接回到上一次成功编辑。
        message = {
          kind: 'error',
          text: `${outcome.message ?? '改动被阻止。'}${formatConflicts(outcome)}`,
        };
        notify(current);
        return outcome;
      }
      const entry = accidentalUndoEntry(current.notes, outcome.state.notes);
      if (!entry) {
        // 谱面没有实际变化（如重复施加同一记号）时不占撤销步。
        commit(outcome.state, { message: { kind: 'success', text: outcome.message ?? '已更新。' } });
        return outcome;
      }
      commit(outcome.state, {
        entry,
        message: { kind: 'success', text: outcome.message ?? '已更新。' },
      });
      return outcome;
    },

    toggleVerified(noteId) {
      const before = !!current.verified[noteId];
      const next = toggleVerified(current, noteId);
      commit(next, {
        entry: { kind: 'verify', noteId, before },
        message: {
          kind: 'info',
          text: next.verified[noteId] ? '已标为已校定。' : '已取消校定标记。',
        },
      });
    },

    undo() {
      const entry = history.pop();
      if (!entry) return false;
      current = applyUndoEntry(current, entry);
      if (selectedId && !current.notes.some((note) => note.id === selectedId)) {
        selectedId = null;
      }
      message = null;
      notify(current);
      return true;
    },

  };
}

function formatConflicts(outcome: EditOutcome): string {
  if (!outcome.conflicts || outcome.conflicts.length === 0) return '';
  const detail = outcome.conflicts
    .map((c) => {
      const what = c.reason === 'pitch' ? '音高' : '记号';
      return `${c.label}（${what} ${c.before}→${c.after}）`;
    })
    .join('；');
  return ` 受影响的已校定音：${detail}。`;
}

export function mountApp(root: HTMLElement): void {
  const persist = (state: AppState) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // 隐私模式等场景忽略持久化失败。
    }
  };

  const controller = createController(loadInitial(), { persist });

  // ---------- 表单状态 ----------
  const form = {
    measure: 1,
    name: 'C' as NoteName,
    octave: 4,
    accidental: null as Accidental | null,
    continuation: false,
  };

  // ---------- 渲染 ----------
  function render(): void {
    const state = controller.getState();
    const selectedId = controller.getSelectedId();
    const message = controller.getMessage();
    const analysis = analyzeNotes(state.notes);
    const rootOf = buildTieChains(state.notes);
    const selectedChainRoot = selectedId ? rootOf.get(selectedId) ?? null : null;

    root.innerHTML = `
      <header class="topbar">
        <h1>单声部校谱页 <span class="subtitle">无调号 · 临时记号沿用 · 延音线整串改</span></h1>
        <p class="rules">规则：同小节同音名同八度沿用最近写下的记号，没写过按本音读；
          延音接续音随起音读且不写记号；改记号只动同一串延音，其他音保留原音高、需要时补号；
          已校定音受保护。</p>
      </header>

      <section class="panel entry-panel">
        <h2>录入音</h2>
        <div class="entry-form">
          <label>小节
            <input id="f-measure" type="number" min="1" step="1" value="${form.measure}" />
          </label>
          <label>音名
            <select id="f-name">
              ${NAMES.map((n) => `<option value="${n}" ${n === form.name ? 'selected' : ''}>${n}</option>`).join('')}
            </select>
          </label>
          <label>八度
            <input id="f-octave" type="number" min="0" max="9" step="1" value="${form.octave}" />
          </label>
          <label>临时记号
            <select id="f-accidental" ${form.continuation ? 'disabled' : ''}>
              <option value="" ${form.accidental === null ? 'selected' : ''}>无</option>
              <option value="sharp" ${form.accidental === 'sharp' ? 'selected' : ''}>♯ 升</option>
              <option value="flat" ${form.accidental === 'flat' ? 'selected' : ''}>♭ 降</option>
              <option value="natural" ${form.accidental === 'natural' ? 'selected' : ''}>♮ 还原</option>
            </select>
          </label>
          <label class="check">
            <input id="f-continuation" type="checkbox" ${form.continuation ? 'checked' : ''} />
            接续前音（延音线）
          </label>
          <button id="btn-add" class="primary" type="button">添加音</button>
        </div>
        <div id="form-errors" class="form-errors" hidden></div>
        <div class="entry-actions">
          <button id="btn-sample" type="button">载入示例谱</button>
          <button id="btn-remove-last" type="button" ${state.notes.length === 0 ? 'disabled' : ''}>删除最后一个音</button>
          <button id="btn-clear" type="button" ${state.notes.length === 0 ? 'disabled' : ''}>清空整谱</button>
          <button id="btn-undo" type="button" ${controller.getHistorySize() === 0 ? 'disabled' : ''}>撤销上一步</button>
        </div>
      </section>

      ${
        message
          ? `<div class="banner ${message.kind}" role="status">${escapeHtml(message.text)}</div>`
          : ''
      }

      <section class="panel score-panel">
        <h2>谱面（点击音进行选择）</h2>
        ${state.notes.length === 0 ? '<p class="empty">还没有音，请先录入或载入示例谱。</p>' : renderScore(state, analysis, rootOf, selectedId, selectedChainRoot)}
      </section>

      ${selectedId ? renderInspector(state, analysis, selectedId) : ''}
    `;

    bindEvents();
  }

  function renderScore(
    state: AppState,
    analysis: Map<string, NoteAnalysis>,
    rootOf: Map<string, string>,
    activeId: string | null,
    selectedChainRoot: string | null,
  ): string {
    const measures = new Map<number, Note[]>();
    for (const note of state.notes) {
      const list = measures.get(note.measure) ?? [];
      list.push(note);
      measures.set(note.measure, list);
    }
    const measureNos = [...measures.keys()].sort((a, b) => a - b);

    return measureNos
      .map((m) => {
        const notes = measures.get(m)!;
        return `
          <div class="measure">
            <h3>第 ${m} 小节</h3>
            <div class="note-row">
              ${notes
                .map((note) => {
                  const a = analysis.get(note.id)!;
                  const chainRoot = rootOf.get(note.id) ?? note.id;
                  const inSelectedChain = chainRoot === selectedChainRoot;
                  const isSelected = note.id === activeId;
                  const verified = !!state.verified[note.id];
                  const classes = ['note-card'];
                  if (isSelected) classes.push('selected');
                  if (inSelectedChain) classes.push('in-chain');
                  if (verified) classes.push('verified');
                  if (note.continuation) classes.push('continuation');
                  return `
                    <button type="button" class="${classes.join(' ')}" data-id="${note.id}"
                      aria-pressed="${isSelected}" title="${escapeHtml(noteLabel(note))}">
                      <span class="pitch">${note.name}${note.octave}
                        ${note.accidental ? `<em class="written">${ACCIDENTAL_GLYPH[note.accidental]}</em>` : ''}
                      </span>
                      <span class="effective">读作 ${escapeHtml(pitchLabel(a.effectivePitch))}</span>
                      <span class="tags">
                        ${sourceTag(a)}
                        ${note.continuation ? '<span class="tag tie">延音接续</span>' : ''}
                        ${verified ? '<span class="tag ok">已校定</span>' : ''}
                      </span>
                    </button>`;
                })
                .join('')}
            </div>
          </div>`;
      })
      .join('');
  }

  function sourceTag(a: NoteAnalysis): string {
    switch (a.source.kind) {
      case 'written':
        return '<span class="tag written">写下记号</span>';
      case 'carried':
        return '<span class="tag carried">小节沿用</span>';
      case 'tie':
        return '<span class="tag tie">随延音起音</span>';
      default:
        return '<span class="tag natural">按本音读</span>';
    }
  }

  function renderInspector(state: AppState, analysis: Map<string, NoteAnalysis>, activeId: string): string {
    const note = state.notes.find((n) => n.id === activeId);
    if (!note) return '';
    const a = analysis.get(activeId)!;
    const verified = !!state.verified[activeId];
    return `
      <section class="panel inspector">
        <h2>校订选中音</h2>
        <p class="inspector-target">
          ${escapeHtml(noteLabel(note))} · 当前读作 <strong>${escapeHtml(pitchLabel(a.effectivePitch))}</strong>
          （记号：${escapeHtml(accidentalLabel(note.accidental))}）
          ${note.continuation ? '· 该音为延音接续，操作会作用于整串' : ''}
        </p>
        <div class="inspector-actions">
          <button type="button" data-edit="sharp">改为 ♯ 升</button>
          <button type="button" data-edit="flat">改为 ♭ 降</button>
          <button type="button" data-edit="natural">改为 ♮ 还原</button>
          <button type="button" data-edit="clear">清除记号（回本音）</button>
          <button type="button" class="warn" data-edit="verify">${verified ? '取消已校定' : '标为已校定'}</button>
        </div>
      </section>`;
  }

  // ---------- 事件 ----------
  function bindEvents(): void {
    const measureInput = root.querySelector<HTMLInputElement>('#f-measure');
    const nameSelect = root.querySelector<HTMLSelectElement>('#f-name');
    const octaveInput = root.querySelector<HTMLInputElement>('#f-octave');
    const accidentalSelect = root.querySelector<HTMLSelectElement>('#f-accidental');
    const continuationBox = root.querySelector<HTMLInputElement>('#f-continuation');

    measureInput?.addEventListener('change', () => {
      form.measure = Number(measureInput.value);
    });
    nameSelect?.addEventListener('change', () => {
      form.name = nameSelect.value as NoteName;
    });
    octaveInput?.addEventListener('change', () => {
      form.octave = Number(octaveInput.value);
    });
    accidentalSelect?.addEventListener('change', () => {
      form.accidental = accidentalSelect.value ? (accidentalSelect.value as Accidental) : null;
    });
    continuationBox?.addEventListener('change', () => {
      form.continuation = continuationBox.checked;
      if (form.continuation) form.accidental = null;
      render();
    });

    root.querySelector('#btn-add')?.addEventListener('click', () => {
      const input: NoteInput = {
        measure: form.measure,
        name: form.name,
        octave: form.octave,
        accidental: form.continuation ? null : form.accidental,
        continuation: form.continuation,
      };
      const result = controller.addNote(input);
      const errorsBox = root.querySelector<HTMLElement>('#form-errors');
      if (!result.ok) {
        if (errorsBox) {
          errorsBox.hidden = false;
          errorsBox.textContent = result.errors.join('；');
        }
        return;
      }
      if (errorsBox) errorsBox.hidden = true;
      render();
    });

    root.querySelector('#btn-sample')?.addEventListener('click', () => {
      controller.loadSample();
      render();
    });

    root.querySelector('#btn-remove-last')?.addEventListener('click', () => {
      controller.removeLast();
      render();
    });

    root.querySelector('#btn-clear')?.addEventListener('click', () => {
      controller.clear();
      render();
    });

    root.querySelector('#btn-undo')?.addEventListener('click', () => {
      controller.undo();
      render();
    });

    root.querySelectorAll<HTMLButtonElement>('.note-card').forEach((card) => {
      card.addEventListener('click', () => {
        controller.select(card.dataset.id!);
        render();
      });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const selectedId = controller.getSelectedId();
        if (!selectedId) return;
        const action = btn.dataset.edit!;
        if (action === 'verify') {
          controller.toggleVerified(selectedId);
        } else {
          const accidental: Accidental | null =
            action === 'clear' ? null : (action as Accidental);
          controller.editAccidental(selectedId, accidental);
        }
        render();
      });
    });
  }

  function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, (ch) => {
      const map: Record<string, string> = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      };
      return map[ch];
    });
  }

  render();
}
