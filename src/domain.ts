// 无调号单声部校谱的核心领域规则（纯函数，不依赖 DOM）。
//
// 规则要点：
// 1. 无调号。每个音的“有效音高”= 本音 + 本小节同音名同八度最近写下的临时记号；
//    没写过记号按本音读。
// 2. 延音线（continuation）连接相邻的同音名同八度音；接续音随起音读，不写记号。
// 3. 改记号时同一串延音一起改；串外音保留原有效音高，必要时补号/改号。
// 4. 改动若会改变“已校定”音的音高或记号，整次改动作废并保留原谱。

export type Accidental = 'sharp' | 'flat' | 'natural';
export type NoteName = 'C' | 'D' | 'E' | 'F' | 'G' | 'A' | 'B';

export interface NoteInput {
  measure: number;
  name: NoteName;
  octave: number;
  accidental: Accidental | null;
  continuation: boolean;
}

export interface Note extends NoteInput {
  id: string;
}

export interface NoteAnalysis {
  note: Note;
  /** 本音在十二平均律中的半音位置（不含任何临时记号），MIDI 风格。 */
  naturalPitch: number;
  /** 实际读出的半音位置（含临时记号/小节沿用/延音线继承）。 */
  effectivePitch: number;
  /** 该音是否实际带偏移（即与本音不同）。 */
  altered: boolean;
  /** 记号来源说明，用于界面展示。 */
  source:
    | { kind: 'written'; fromId: string } // 自己身上写了记号
    | { kind: 'carried'; fromId: string } // 沿用本小节前面某音的记号
    | { kind: 'tie'; fromId: string } // 延音线接续，随起音读
    | { kind: 'natural' }; // 无记号可沿用，按本音读
}

export interface AppState {
  notes: Note[];
  verified: Record<string, boolean>;
}

export interface EditOutcome {
  ok: boolean;
  state: AppState;
  /** 延音串内记号发生变化的音。 */
  changed: string[];
  /** 串外为保持原音高而补号/改号的音。 */
  adjusted: string[];
  /** ok=false 时：阻止改动的已校定音。 */
  conflicts?: NoteConflict[];
  message?: string;
}

export interface NoteConflict {
  noteId: string;
  label: string;
  reason: 'pitch' | 'accidental';
  before: string;
  after: string;
}

const SEMITONE: Record<Accidental, number> = {
  sharp: 1,
  flat: -1,
  natural: 0,
};

const NAME_TO_SEMITONE: Record<NoteName, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

export const ACCIDENTAL_GLYPH: Record<Accidental, string> = {
  sharp: '♯',
  flat: '♭',
  natural: '♮',
};

export function naturalMidi(name: NoteName, octave: number): number {
  return (octave + 1) * 12 + NAME_TO_SEMITONE[name];
}

export function pitchWith(accidental: Accidental | null, name: NoteName, octave: number): number {
  return naturalMidi(name, octave) + (accidental ? SEMITONE[accidental] : 0);
}

export function accidentalLabel(accidental: Accidental | null): string {
  return accidental ? ACCIDENTAL_GLYPH[accidental] : '无记号';
}

export function pitchLabel(pitch: number): string {
  const names = ['C', 'C♯/D♭', 'D', 'D♯/E♭', 'E', 'F', 'F♯/G♭', 'G', 'G♯/A♭', 'A', 'A♯/B♭', 'B'] as const;
  const name = names[((pitch % 12) + 12) % 12];
  return `${name}${Math.floor(pitch / 12) - 1}`;
}

export function noteLabel(note: Note): string {
  return `第${note.measure}小节 ${note.name}${note.octave}${
    note.accidental ? ACCIDENTAL_GLYPH[note.accidental] : ''
  }${note.continuation ? '（延音接续）' : ''}`;
}

function slotKey(note: { name: NoteName; octave: number }): string {
  return `${note.name}/${note.octave}`;
}

/**
 * 构建延音线串：每个音映射到其所属串的起音 id。
 * 接续音必须与序列中前一个音同音名同八度，否则视为断链（自成一串）。
 */
export function buildTieChains(notes: Note[]): Map<string, string> {
  const rootOf = new Map<string, string>();
  for (let i = 0; i < notes.length; i++) {
    const note = notes[i];
    if (!note.continuation) {
      rootOf.set(note.id, note.id);
      continue;
    }
    const prev = notes[i - 1];
    if (prev && prev.name === note.name && prev.octave === note.octave) {
      rootOf.set(note.id, rootOf.get(prev.id) ?? prev.id);
    } else {
      rootOf.set(note.id, note.id);
    }
  }
  return rootOf;
}

/**
 * 按规则计算每个音的有效音高与记号来源。
 * - 接续音：不写记号，直接继承延音串起音的有效音高，且不影响小节记号沿用表。
 * - 非接续音：自身写了记号就按记号读并登记沿用；否则沿用本小节同音名同八度
 *   最近写下的记号；都没有则按本音读。
 */
export function analyzeNotes(notes: Note[]): Map<string, NoteAnalysis> {
  const result = new Map<string, NoteAnalysis>();
  const rootOf = buildTieChains(notes);
  // key: 小节 + 音名/八度 -> 最近一次“写下记号”产生的半音偏移与来源音。
  const measureCarry = new Map<string, { semitone: number; fromId: string }>();

  for (const note of notes) {
    const natural = naturalMidi(note.name, note.octave);
    const key = `${note.measure}:${slotKey(note)}`;

    if (note.continuation) {
      const rootId = rootOf.get(note.id) ?? note.id;
      const root = result.get(rootId);
      const effective = root ? root.effectivePitch : natural;
      result.set(note.id, {
        note,
        naturalPitch: natural,
        effectivePitch: effective,
        altered: effective !== natural,
        source: { kind: 'tie', fromId: rootId },
      });
      continue;
    }

    const carried = measureCarry.get(key);
    let effective: number;
    let source: NoteAnalysis['source'];

    if (note.accidental) {
      effective = pitchWith(note.accidental, note.name, note.octave);
      source = { kind: 'written', fromId: note.id };
      measureCarry.set(key, { semitone: effective - natural, fromId: note.id });
    } else if (carried) {
      effective = natural + carried.semitone;
      source = { kind: 'carried', fromId: carried.fromId };
    } else {
      effective = natural;
      source = { kind: 'natural' };
    }

    result.set(note.id, { note, naturalPitch: natural, effectivePitch: effective, altered: effective !== natural, source });
  }

  return result;
}

/**
 * 决定一个非接续音为读出 target 音高应写下什么记号。
 * @param offset 目标相对本音的半音偏移
 * @param carried 进入该音前本小节已沿用的偏移（null 表示无沿用）
 * @param previousWritten 该音原有的记号（沿用已足够时保留原写法，不新增记号）
 * @param isChainRoot 该音是否为本次编辑的延音串起音
 * @param forceMark 是否为显式改号（升/降/还原）：显式还原必须写下 ♮；
 *                  清除记号（forceMark=false）时若无冲突沿用则留空。
 */
function chooseWritten(
  offset: number,
  carried: { semitone: number } | null,
  previousWritten: Accidental | null,
  isChainRoot: boolean,
  forceMark: boolean,
): Accidental | null {
  if (isChainRoot) {
    // 起音是本次编辑的目标：显式升/降/还原一定落号（还原写 ♮）；
    // 清除记号时，只有会破坏沿用才补还原号，否则留空。
    if (offset === 1) return 'sharp';
    if (offset === -1) return 'flat';
    if (forceMark) return 'natural';
    return carried !== null && carried.semitone !== 0 ? 'natural' : null;
  }

  // 串外音：若“不写号、仅靠小节沿用”就能读出目标音高，
  // 且原记号本身不会读出别的音高，则保留原写法。
  // 这样改号只影响本串与必要的补号音，不会把别处靠沿用读取的音卡逐个改成显式记号。
  const unmarkedOffset = carried?.semitone ?? 0;
  if (unmarkedOffset === offset) {
    if (previousWritten === null || SEMITONE[previousWritten] === offset) {
      return previousWritten;
    }
  }

  if (offset === 1) return 'sharp';
  if (offset === -1) return 'flat';
  // offset === 0：还原/本音。
  // 目标即本音，且没有冲突沿用：不写记号。
  if (carried === null || carried.semitone === 0) {
    return null;
  }
  // 有冲突沿用又要回本音：补还原号。
  return 'natural';
}

/**
 * 对某个延音串施加升/降/还原（accidental=null 表示清除记号、回到本音）。
 * 同串所有音一起改；串外音保持原有效音高，需要时补号/改号。
 * 已校定音的音高或记号若会变化，整次改动作废、原谱保留。
 */
export function applyAccidentalEdit(
  prev: AppState,
  noteId: string,
  accidental: Accidental | null,
): EditOutcome {
  const note = prev.notes.find((n) => n.id === noteId);
  if (!note) {
    return { ok: false, state: prev, changed: [], adjusted: [], message: '找不到指定音。' };
  }

  const rootOf = buildTieChains(prev.notes);
  const chainRoot = rootOf.get(noteId) ?? noteId;
  const chainIds = new Set(
    prev.notes.filter((n) => (rootOf.get(n.id) ?? n.id) === chainRoot).map((n) => n.id),
  );
  const beforeAnalysis = analyzeNotes(prev.notes);
  const rootBefore = beforeAnalysis.get(chainRoot);
  const rootNote = prev.notes.find((n) => n.id === chainRoot);
  if (!rootBefore || !rootNote) {
    return { ok: false, state: prev, changed: [], adjusted: [], message: '内部错误：找不到延音串起音。' };
  }

  // 整串的目标音高由起音决定。
  const targetChainPitch = accidental
    ? pitchWith(accidental, rootNote.name, rootNote.octave)
    : rootBefore.naturalPitch;

  // 串内统一新音高；串外保持当前有效音高。
  const targetPitch = new Map<string, number>();
  for (const n of prev.notes) {
    targetPitch.set(
      n.id,
      chainIds.has(n.id) ? targetChainPitch : beforeAnalysis.get(n.id)!.effectivePitch,
    );
  }

  // 顺序重写谱面：串外音只在“需要时”补号/改号，优先沿用小节记号。
  // 先按原谱算出每个非接续音“本应写下”的记号，再与原有记号比较：
  // 没变的音卡直接复用原对象，只有实际改动的音才生成新对象。
  const proposedNotes: Note[] = [];
  const measureCarry = new Map<string, { semitone: number; fromId: string }>();

  for (const n of prev.notes) {
    const natural = naturalMidi(n.name, n.octave);
    const key = `${n.measure}:${slotKey(n)}`;
    const target = targetPitch.get(n.id)!;

    // 接续音永远不写记号；原谱已是 null 时复用原对象。
    if (n.continuation) {
      proposedNotes.push(n.accidental === null ? n : { ...n, accidental: null });
      continue;
    }

    const carried = measureCarry.get(key) ?? null;
    const offset = target - natural;
    const isChainRoot = chainIds.has(n.id) && chainRoot === n.id;
    const written = chooseWritten(offset, carried, n.accidental, isChainRoot, accidental !== null);
    const effective = natural + (written ? SEMITONE[written] : carried?.semitone ?? 0);

    if (effective !== target) {
      return { ok: false, state: prev, changed: [], adjusted: [], message: '内部错误：补号后音高与目标不一致。' };
    }
    if (written) {
      measureCarry.set(key, { semitone: effective - natural, fromId: n.id });
    }
    // 记号没变的音卡保留原对象，不产生额外撤销/渲染负担。
    proposedNotes.push(written === n.accidental ? n : { ...n, accidental: written });
  }

  const afterAnalysis = analyzeNotes(proposedNotes);
  const proposedById = new Map(proposedNotes.map((n) => [n.id, n]));

  // 已校定保护：音高或记号任一变化即阻止，原谱保留。
  const conflicts: NoteConflict[] = [];
  for (const n of prev.notes) {
    if (!prev.verified[n.id]) continue;
    const a = beforeAnalysis.get(n.id)!;
    const b = afterAnalysis.get(n.id)!;
    const newWritten = proposedById.get(n.id)!.accidental;
    if (b.effectivePitch !== a.effectivePitch) {
      conflicts.push({
        noteId: n.id,
        label: noteLabel(n),
        reason: 'pitch',
        before: pitchLabel(a.effectivePitch),
        after: pitchLabel(b.effectivePitch),
      });
    } else if (newWritten !== n.accidental) {
      conflicts.push({
        noteId: n.id,
        label: noteLabel(n),
        reason: 'accidental',
        before: accidentalLabel(n.accidental),
        after: accidentalLabel(newWritten),
      });
    }
  }

  if (conflicts.length > 0) {
    return {
      ok: false,
      state: prev,
      changed: [],
      adjusted: [],
      conflicts,
      message: `改动被阻止：${conflicts.map((c) => c.label).join('、')} 已校定，原谱保留。`,
    };
  }

  const changed: string[] = [];
  const adjusted: string[] = [];
  for (const n of prev.notes) {
    const nw = proposedById.get(n.id)!;
    if (nw.accidental !== n.accidental) {
      (chainIds.has(n.id) ? changed : adjusted).push(n.id);
    }
  }

  return {
    ok: true,
    state: { notes: proposedNotes, verified: { ...prev.verified } },
    changed,
    adjusted,
    message:
      changed.length > 0
        ? `延音串已改为${accidentalLabel(accidental)}${
            adjusted.length > 0 ? `；为保持原音高，对 ${adjusted.length} 个串外音补/改了记号` : ''
          }。`
        : '记号没有变化。',
  };
}

export function toggleVerified(prev: AppState, noteId: string): AppState {
  const verified = { ...prev.verified };
  if (verified[noteId]) {
    delete verified[noteId];
  } else {
    verified[noteId] = true;
  }
  return { ...prev, verified };
}

export function replaceScore(notes: NoteInput[]): AppState {
  return {
    notes: notes.map((n, i) => ({ ...n, id: `n${i + 1}-${Math.random().toString(36).slice(2, 8)}` })),
    verified: {},
  };
}

export function appendNote(prev: AppState, input: NoteInput): AppState {
  const id = `n${prev.notes.length + 1}-${Math.random().toString(36).slice(2, 8)}`;
  const note: Note = { ...input, id };
  if (note.continuation) {
    // 接续音随起音读，不写记号。
    note.accidental = null;
  }
  return { ...prev, notes: [...prev.notes, note] };
}

export function removeLastNote(prev: AppState): AppState {
  if (prev.notes.length === 0) return prev;
  const removedId = prev.notes[prev.notes.length - 1].id;
  const verified = { ...prev.verified };
  delete verified[removedId];
  return { ...prev, notes: prev.notes.slice(0, -1), verified };
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateInput(input: NoteInput, prevNotes: Note[]): ValidationResult {
  const errors: string[] = [];
  if (!Number.isInteger(input.measure) || input.measure < 1) {
    errors.push('小节号必须是不小于 1 的整数。');
  }
  if (!Number.isInteger(input.octave) || input.octave < 0 || input.octave > 9) {
    errors.push('八度必须在 0–9 之间。');
  }
  if (input.continuation) {
    const last = prevNotes[prevNotes.length - 1];
    if (!last) {
      errors.push('第一个音不能是接续音。');
    } else if (last.name !== input.name || last.octave !== input.octave) {
      errors.push(`接续音必须与前一音（${last.name}${last.octave}）同音名同八度。`);
    }
    if (input.accidental) {
      errors.push('接续音随起音读，不能写临时记号。');
    }
  }
  if (prevNotes.length > 0) {
    const last = prevNotes[prevNotes.length - 1];
    if (input.measure < last.measure) {
      errors.push(`小节号不能早于前一音所在的第 ${last.measure} 小节。`);
    }
  }
  return { valid: errors.length === 0, errors };
}
