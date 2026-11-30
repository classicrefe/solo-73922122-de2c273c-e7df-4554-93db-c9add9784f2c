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

const NAMES: NoteName[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const STORAGE_KEY = 'score-proofreader-v1';

interface UiSnapshot {
  state: AppState;
  selectedId: string | null;
  message: { kind: 'info' | 'error' | 'success'; text: string } | null;
}

const SAMPLE: NoteInput[] = [
  { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
  { measure: 1, name: 'C', octave: 4, accidental: null, continuation: true },
  { measure: 1, name: 'E', octave: 4, accidental: null, continuation: false },
  { measure: 2, name: 'C', octave: 4, accidental: null, continuation: false },
  { measure: 2, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
  { measure: 2, name: 'C', octave: 4, accidental: null, continuation: true },
  { measure: 2, name: 'G', octave: 4, accidental: null, continuation: false },
];

function loadInitial(): UiSnapshot {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as AppState;
      if (Array.isArray(parsed.notes)) {
        return { state: parsed, selectedId: null, message: null };
      }
    }
  } catch {
    // 存储损坏时退回空谱。
  }
  return { state: { notes: [], verified: {} }, selectedId: null, message: null };
}

export function mountApp(root: HTMLElement): void {
  let history: UiSnapshot[] = [];
  let current: UiSnapshot = loadInitial();

  const persist = () => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(current.state));
    } catch {
      // 隐私模式等场景忽略持久化失败。
    }
  };

  const commit = (next: UiSnapshot, pushHistory = true) => {
    if (pushHistory) history.push(current);
    current = next;
    persist();
    render();
  };

  const undo = () => {
    const prev = history.pop();
    if (prev) {
      current = prev;
      persist();
      render();
    }
  };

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
    const { state, selectedId, message } = current;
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
          <button id="btn-undo" type="button" ${history.length === 0 ? 'disabled' : ''}>撤销上一步</button>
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
    selectedId: string | null,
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
                  const isSelected = note.id === selectedId;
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

  function renderInspector(state: AppState, analysis: Map<string, NoteAnalysis>, selectedId: string): string {
    const note = state.notes.find((n) => n.id === selectedId);
    if (!note) return '';
    const a = analysis.get(selectedId)!;
    const verified = !!state.verified[selectedId];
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
      const validation = validateInput(input, current.state.notes);
      const errorsBox = root.querySelector<HTMLElement>('#form-errors');
      if (!validation.valid) {
        if (errorsBox) {
          errorsBox.hidden = false;
          errorsBox.textContent = validation.errors.join('；');
        }
        return;
      }
      if (errorsBox) errorsBox.hidden = true;
      const next = appendNote(current.state, input);
      commit({ state: next, selectedId: current.selectedId, message: null });
    });

    root.querySelector('#btn-sample')?.addEventListener('click', () => {
      history = [];
      commit({ state: replaceScore(SAMPLE), selectedId: null, message: { kind: 'info', text: '已载入示例谱。' } }, false);
    });

    root.querySelector('#btn-remove-last')?.addEventListener('click', () => {
      const next = removeLastNote(current.state);
      const selectedId = current.selectedId && !next.notes.some((n) => n.id === current.selectedId)
        ? null
        : current.selectedId;
      commit({ state: next, selectedId, message: null });
    });

    root.querySelector('#btn-clear')?.addEventListener('click', () => {
      history = [];
      commit({ state: { notes: [], verified: {} }, selectedId: null, message: null }, false);
    });

    root.querySelector('#btn-undo')?.addEventListener('click', undo);

    root.querySelectorAll<HTMLButtonElement>('.note-card').forEach((card) => {
      card.addEventListener('click', () => {
        const id = card.dataset.id!;
        commit({ ...current, selectedId: id, message: null }, false);
      });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!current.selectedId) return;
        const action = btn.dataset.edit!;
        if (action === 'verify') {
          const next = toggleVerified(current.state, current.selectedId);
          const verified = !!next.verified[current.selectedId];
          commit({
            state: next,
            selectedId: current.selectedId,
            message: { kind: 'info', text: verified ? '已标为已校定。' : '已取消校定标记。' },
          });
          return;
        }
        const accidental: Accidental | null =
          action === 'clear' ? null : (action as Accidental);
        const outcome: EditOutcome = applyAccidentalEdit(current.state, current.selectedId, accidental);
        if (!outcome.ok) {
          commit({
            ...current,
            message: { kind: 'error', text: `${outcome.message ?? '改动被阻止。'}${formatConflicts(outcome)}` },
          }, false);
          return;
        }
        commit({
          state: outcome.state,
          selectedId: current.selectedId,
          message: { kind: 'success', text: outcome.message ?? '已更新。' },
        });
      });
    });
  }

  function formatConflicts(outcome: EditOutcome): string {
    if (!outcome.conflicts || outcome.conflicts.length === 0) return '';
    const detail = outcome.conflicts
      .map((c) => `${c.label}（${c.reason === 'pitch' ? `音高 ${c.before}→${c.after}` : `记号 ${c.before}→${c.after}`}）`)
      .join('；');
    return ` 受影响的已校定音：${detail}。`;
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
