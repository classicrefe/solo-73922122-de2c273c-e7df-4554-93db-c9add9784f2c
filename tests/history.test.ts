import { describe, expect, it } from 'vitest';
import {
  Accidental,
  AppState,
  NoteInput,
  analyzeNotes,
  applyAccidentalEdit,
  replaceScore,
} from '../src/domain';
import {
  UndoEntry,
  accidentalUndoEntry,
  applyUndoEntry,
  undoLogBytes,
} from '../src/history';

/** 旧实现快照式撤销的大小（整份谱面逐步入栈），用于对照。 */
function snapshotStyleBytes(snapshots: AppState[]): number {
  return new TextEncoder().encode(JSON.stringify(snapshots)).length;
}

function makeState(inputs: NoteInput[]): AppState {
  return replaceScore(inputs);
}

function written(state: AppState): (string | null)[] {
  return state.notes.map((n) => n.accidental);
}

/** 每小节 3 个音：写下升号的 C、沿用 C、G。 */
function longScore(measures: number): AppState {
  const inputs: NoteInput[] = [];
  for (let m = 1; m <= measures; m++) {
    inputs.push({ measure: m, name: 'C', octave: 4, accidental: 'sharp', continuation: false });
    inputs.push({ measure: m, name: 'C', octave: 4, accidental: null, continuation: false });
    inputs.push({ measure: m, name: 'G', octave: 4, accidental: null, continuation: false });
  }
  return makeState(inputs);
}

/**
 * 在每小节第一个音上做单卡改号（同小节沿用音会被补号），
 * 依次还原 undo 记录。返回记录与每步结果。
 */
function singleCardEdits(
  state: AppState,
  steps: number,
): { entries: UndoEntry[]; after: AppState } {
  let current = state;
  const entries: UndoEntry[] = [];
  for (let step = 0; step < steps; step++) {
    const target = current.notes[step * 3];
    // 依次在 升→降→还原→升… 之间切换，保证每次都有实际变化。
    const accidental = step % 2 === 0 ? 'flat' : 'natural';
    const outcome = applyAccidentalEdit(current, target.id, accidental);
    expect(outcome.ok).toBe(true);
    const entry = accidentalUndoEntry(current.notes, outcome.state.notes);
    expect(entry).not.toBeNull();
    entries.push(entry!);
    current = outcome.state;
  }
  return { entries, after: current };
}

/** 反复点同一张起音卡、交替改号（同一小节内来回）。 */
function localCardEdits(
  state: AppState,
  steps: number,
): { entries: UndoEntry[]; after: AppState } {
  let current = state;
  const entries: UndoEntry[] = [];
  // 每步都与当前记号不同，保证都是真实改动。
  for (let step = 0; step < steps; step++) {
    const currentWritten = current.notes[0].accidental;
    const next: Accidental = currentWritten === 'flat' ? 'sharp' : 'flat';
    const outcome = applyAccidentalEdit(current, current.notes[0].id, next);
    expect(outcome.ok).toBe(true);
    const entry = accidentalUndoEntry(current.notes, outcome.state.notes);
    expect(entry).not.toBeNull();
    entries.push(entry!);
    current = outcome.state;
  }
  return { entries, after: current };
}

/** 单卡改号每一步都会带出同小节沿用音的补号；这正是“整谱快照”浪费的根源。 */
function snapshotStyleBytesForRun(state: AppState, steps: number): number {
  let current = state;
  const snapshots: AppState[] = [state];
  for (let step = 0; step < steps; step++) {
    const target = current.notes[step * 3];
    current = applyAccidentalEdit(current, target.id, step % 2 === 0 ? 'flat' : 'natural').state;
    snapshots.push(current);
  }
  return snapshotStyleBytes(snapshots);
}

describe('撤销记录：只存实际改动', () => {
  it('一条改号记录只含变化的音卡下标与记号，不含整谱', () => {
    const state = makeState([
      { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
      { measure: 1, name: 'C', octave: 4, accidental: null, continuation: false },
      { measure: 1, name: 'G', octave: 4, accidental: null, continuation: false },
    ]);
    const outcome = applyAccidentalEdit(state, state.notes[0].id, 'natural');
    const entry = accidentalUndoEntry(state.notes, outcome.state.notes)!;
    const payload = JSON.stringify(entry);
    expect(entry.kind).toBe('accidental');
    if (entry.kind !== 'accidental') throw new Error('unreachable');
    // 起音与串外补号两个音卡，均在记录里。
    expect(entry.changes.map((c) => [c.index, c.before])).toEqual([
      [0, 'sharp'],
      [1, null],
    ]);
    // 记录里不应出现音名/八度/小节等整谱字段。
    expect(payload).not.toContain('measure');
    expect(payload).not.toContain('octave');
    expect(payload).not.toContain('"name"');
  });

  it('改号与它带出的串外补号合并为一条记录，一次撤销全部还原', () => {
    const state = makeState([
      { measure: 1, name: 'C', octave: 4, accidental: 'flat', continuation: false },
      { measure: 1, name: 'C', octave: 4, accidental: null, continuation: false },
      { measure: 1, name: 'C', octave: 4, accidental: null, continuation: false },
    ]);
    // 起音转升：同小节后面的音靠沿用仍读升 C，保留无号；
    // 若改成会回本音的还原，则两个沿用音都要补号 —— 这正是合并场景。
    const outcome = applyAccidentalEdit(state, state.notes[0].id, 'natural');
    expect(written(outcome.state)).toEqual(['natural', 'flat', null]);
    const entry = accidentalUndoEntry(state.notes, outcome.state.notes)!;
    if (entry.kind !== 'accidental') throw new Error('unreachable');
    expect(entry.changes.length).toBe(2); // 起音 + 一个串外补号音（后一个沿用即可）

    const undone = applyUndoEntry(outcome.state, entry);
    expect(written(undone)).toEqual(['flat', null, null]);
    const before = analyzeNotes(state.notes);
    const after = analyzeNotes(undone.notes);
    for (const note of state.notes) {
      expect(after.get(note.id)!.effectivePitch).toBe(before.get(note.id)!.effectivePitch);
    }
  });

  it('靠小节沿用读的卡改动前无号，撤销后恢复无号并重新按沿用读取', () => {
    const state = makeState([
      { measure: 1, name: 'A', octave: 4, accidental: 'flat', continuation: false },
      { measure: 1, name: 'A', octave: 4, accidental: null, continuation: false },
    ]);
    const outcome = applyAccidentalEdit(state, state.notes[1].id, 'natural');
    // 第二个音为了回本音写下还原号。
    expect(written(outcome.state)).toEqual(['flat', 'natural']);
    const entry = accidentalUndoEntry(state.notes, outcome.state.notes)!;
    const undone = applyUndoEntry(outcome.state, entry);
    expect(written(undone)).toEqual(['flat', null]);
    const analysis = analyzeNotes(undone.notes);
    expect(analysis.get(undone.notes[1].id)!.source.kind).toBe('carried');
  });

  it('跨小节接续音撤销后随恢复后的起音读', () => {
    const state = makeState([
      { measure: 1, name: 'D', octave: 4, accidental: 'sharp', continuation: false },
      { measure: 2, name: 'D', octave: 4, accidental: null, continuation: true },
    ]);
    const outcome = applyAccidentalEdit(state, state.notes[1].id, 'flat');
    const entry = accidentalUndoEntry(state.notes, outcome.state.notes)!;
    const undone = applyUndoEntry(outcome.state, entry);
    expect(written(undone)).toEqual(['sharp', null]);
    const analysis = analyzeNotes(undone.notes);
    const root = analysis.get(undone.notes[0].id)!;
    const tie = analysis.get(undone.notes[1].id)!;
    expect(tie.effectivePitch).toBe(root.effectivePitch);
    expect(tie.source.kind).toBe('tie');
    expect(tie.effectivePitch).toBe(root.naturalPitch + 1); // 随恢复后的升号起音读
  });

  it('撤销后其余音卡对象保持不变（只改记录中的音卡）', () => {
    const state = makeState([
      { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
      { measure: 1, name: 'E', octave: 4, accidental: null, continuation: false },
      { measure: 2, name: 'G', octave: 4, accidental: 'flat', continuation: false },
    ]);
    const outcome = applyAccidentalEdit(state, state.notes[0].id, 'natural');
    const entry = accidentalUndoEntry(state.notes, outcome.state.notes)!;
    const undone = applyUndoEntry(outcome.state, entry);
    // 未改动的音卡沿用改号后的对象，撤销没有整谱重建。
    expect(undone.notes[1]).toBe(outcome.state.notes[1]);
    expect(undone.notes[2]).toBe(outcome.state.notes[2]);
    expect(undone.notes[0]).not.toBe(outcome.state.notes[0]);
    expect(undone.notes[0].accidental).toBe('sharp');
  });

  it('录入/删尾记录只含新卡或最后一张卡，并恢复顺序、位置与校定状态', () => {
    const base = makeState([
      { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
      { measure: 1, name: 'C', octave: 4, accidental: null, continuation: true },
    ]);
    const notes = base.notes;
    const appendEntry: UndoEntry = { kind: 'append', index: 2, noteId: 'new-note' };
    const afterAppend: AppState = {
      notes: [...notes, { id: 'new-note', measure: 2, name: 'G', octave: 4, accidental: null, continuation: false }],
      verified: {},
    };
    const undoneAppend = applyUndoEntry(afterAppend, appendEntry);
    expect(undoneAppend.notes).toEqual(notes);
    // 记录体量：只有定位信息。
    expect(undoLogBytes([appendEntry])).toBeLessThan(80);

    const removed = notes[1];
    const removeEntry: UndoEntry = { kind: 'remove-last', index: 1, note: removed, verified: true };
    const afterRemove: AppState = { notes: notes.slice(0, 1), verified: {} };
    const undoneRemove = applyUndoEntry(afterRemove, removeEntry);
    expect(undoneRemove.notes.map((n) => n.id)).toEqual(notes.map((n) => n.id));
    expect(undoneRemove.notes[1]).toEqual(removed);
    expect(undoneRemove.verified[removed.id]).toBe(true);
    // 记录只需最后一张音卡，不需要整谱。
    expect(undoLogBytes([removeEntry])).toBeLessThan(undoLogBytes([{ kind: 'accidental', changes: [] }]) + 400);
  });

  it('校定记录只存音卡 id 与原标记', () => {
    const entry: UndoEntry = { kind: 'verify', noteId: 'n1', before: false };
    const undone = applyUndoEntry({ notes: [], verified: { n1: true } }, entry);
    expect(undone.verified.n1).toBeUndefined();
    const redone = applyUndoEntry(undone, { kind: 'verify', noteId: 'n1', before: true });
    expect(redone.verified.n1).toBe(true);
    expect(undoLogBytes([entry])).toBeLessThan(60);
  });

  it('被拦下的改号没有记录；无实际变化也不产生记录', () => {
    const state = makeState([
      { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
      { measure: 2, name: 'C', octave: 4, accidental: null, continuation: true },
    ]);
    const blocked = applyAccidentalEdit({ ...state, verified: { [state.notes[1].id]: true } }, state.notes[0].id, 'natural');
    expect(blocked.ok).toBe(false);
    expect(accidentalUndoEntry(state.notes, blocked.state.notes)).toBeNull();

    const noop = applyAccidentalEdit(state, state.notes[0].id, 'sharp');
    expect(noop.ok).toBe(true);
    expect(accidentalUndoEntry(state.notes, noop.state.notes)).toBeNull();
  });

  it('同样 5 次单卡改号：长谱与短谱的撤销记录字节数一致，且远小于快照式记录', () => {
    const short = longScore(5); // 15 个音
    const long = longScore(200); // 600 个音
    expect(short.notes.length).toBe(15);
    expect(long.notes.length).toBe(600);

    // 模拟真实校订：每步只改“已改过音的下一个小节起音”，
    // 长谱与短谱的执行路径完全一致，记录只含改动音卡。
    const shortRun = singleCardEdits(short, 5);
    const longRun = singleCardEdits(long, 5);
    expect(shortRun.entries.length).toBe(5);
    expect(longRun.entries.length).toBe(5);

    const shortBytes = undoLogBytes(shortRun.entries);
    const longBytes = undoLogBytes(longRun.entries);
    // 每步落在不同小节，只有起音及其同小节补号音进入记录。
    expect(longBytes).toBe(shortBytes);
    // 每步仅“起音 + 一个补号音”两三条小记录，平均远小于整谱。
    expect(longBytes / longRun.entries.length).toBeLessThan(200);

    // 同一小节里连续改号（起音+沿用音，不波及别的小节）同样保持稳定。
    const localRun = localCardEdits(long, 5);
    expect(undoLogBytes(localRun.entries)).toBeLessThan(shortBytes * 2);

    // 旧实现：每步压入整份谱面快照，随谱长线性膨胀。
    const shortSnapBytes = snapshotStyleBytesForRun(short, 5);
    const longSnapBytes = snapshotStyleBytesForRun(long, 5);
    expect(longSnapBytes).toBeGreaterThan(shortSnapBytes * 10);
    expect(longSnapBytes / longBytes).toBeGreaterThan(20);

    // 长谱连续撤销 5 步，逐字段回到改动前。
    let current = longRun.after;
    for (let i = longRun.entries.length - 1; i >= 0; i--) {
      current = applyUndoEntry(current, longRun.entries[i]);
    }
    expect(written(current)).toEqual(written(long));
    expect(current.notes.map((n) => n.id)).toEqual(long.notes.map((n) => n.id));
    // 未改动的音卡连对象都没被替换。
    expect(current.notes[2]).toBe(long.notes[2]);
  });
});
