// 撤销记录：只保存定位索引与“实际改动”的最小数据，不再保存整份谱面快照。
//
// 每一步撤销记录：
// - accidental：改号及它带出的串外补号，逐个音卡记下改动前的记号；
// - verify：单个音的校定标记改动前的值；
// - append：新录入音卡所在的位置与 id（撤销时移除）；
// - remove-last：被删音卡的完整数据、原位置与校定状态（撤销时原样插回）。
//
// 音卡本身以 notes 数组下标定位；录/删尾这类结构性操作各有独立记录，
// 因此撤销严格按后进先出执行时，索引始终指向原音卡。

import { Accidental, AppState, Note } from './domain';

/** 一个音卡在一次改号中实际发生变化的记号。 */
export interface AccidentalChange {
  /** 音卡在 notes 中的下标（唯一定位索引）。 */
  index: number;
  /** 改动前写下的记号；null 表示原本无号（例如靠小节沿用）。 */
  before: Accidental | null;
}

export type UndoEntry =
  | { kind: 'accidental'; changes: AccidentalChange[] }
  | { kind: 'verify'; noteId: string; before: boolean }
  | { kind: 'append'; index: number; noteId: string }
  | { kind: 'remove-last'; index: number; note: Note; verified: boolean };

/**
 * 比较改号前后谱面，只挑出记号真正变化的音卡。
 * 串内改号与串外补号会合并进同一条 accidental 记录，撤销时一起还原。
 */
export function diffAccidentalChanges(prevNotes: Note[], nextNotes: Note[]): AccidentalChange[] {
  const nextById = new Map(nextNotes.map((note) => [note.id, note]));
  const changes: AccidentalChange[] = [];
  for (let index = 0; index < prevNotes.length; index++) {
    const before = prevNotes[index];
    const after = nextById.get(before.id);
    // 结构变化（录入/删尾）由各自的撤销记录处理，这里只看同位置音卡的记号。
    if (!after) continue;
    if (after.accidental !== before.accidental) {
      changes.push({ index, before: before.accidental });
    }
  }
  return changes;
}

/**
 * 为一次改号生成撤销记录：串内改号与串外补号都属于同一步，
 * 因此合并成一条 accidental 记录；没有实际变化时返回 null，不占撤销步。
 */
export function accidentalUndoEntry(prevNotes: Note[], nextNotes: Note[]): UndoEntry | null {
  const changes = diffAccidentalChanges(prevNotes, nextNotes);
  return changes.length > 0 ? { kind: 'accidental', changes } : null;
}

/** 按一条撤销记录回退谱面；除记录中的音卡/校定标记外，其余对象保持不变。 */
export function applyUndoEntry(state: AppState, entry: UndoEntry): AppState {
  switch (entry.kind) {
    case 'accidental': {
      if (entry.changes.length === 0) return state;
      const notes = state.notes.slice();
      for (const change of entry.changes) {
        const note = notes[change.index];
        if (!note) continue;
        // 定位只靠下标：改号不改动音卡顺序，后进先出时下标必然指向原音卡。
        notes[change.index] = { ...note, accidental: change.before };
      }
      return { ...state, notes };
    }

    case 'verify': {
      const verified = { ...state.verified };
      if (entry.before) {
        verified[entry.noteId] = true;
      } else {
        delete verified[entry.noteId];
      }
      return { ...state, verified };
    }

    case 'append': {
      let index = entry.index;
      if (state.notes[index]?.id !== entry.noteId) {
        index = state.notes.findIndex((note) => note.id === entry.noteId);
      }
      if (index < 0) return state;
      const notes = state.notes.slice(0, index).concat(state.notes.slice(index + 1));
      const verified = { ...state.verified };
      delete verified[entry.noteId];
      return { ...state, notes, verified };
    }

    case 'remove-last': {
      const notes = state.notes.slice();
      const index = Math.min(Math.max(entry.index, 0), notes.length);
      // 原 id、原位置、原谱面数据一并恢复（Note 自带 id）。
      notes.splice(index, 0, { ...entry.note });
      const verified = { ...state.verified };
      if (entry.verified) {
        verified[entry.note.id] = true;
      } else {
        delete verified[entry.note.id];
      }
      return { ...state, notes, verified };
    }

    default:
      return state;
  }
}

/** 撤销记录序列化后的 UTF-8 字节数，用于对比内存/存储占用。 */
export function undoLogBytes(entries: UndoEntry[]): number {
  return new TextEncoder().encode(JSON.stringify(entries)).length;
}
