import { describe, expect, it } from 'vitest';
import {
  Accidental,
  AppState,
  Note,
  NoteInput,
  analyzeNotes,
  appendNote,
  applyAccidentalEdit,
  buildTieChains,
  naturalMidi,
  replaceScore,
  validateInput,
} from '../src/domain';

function makeState(inputs: NoteInput[]): AppState {
  return replaceScore(inputs);
}

function byIndex(notes: Note[], i: number): Note {
  return notes[i];
}

function pitches(state: AppState): number[] {
  const analysis = analyzeNotes(state.notes);
  return state.notes.map((n) => analysis.get(n.id)!.effectivePitch);
}

function written(state: AppState): (Accidental | null)[] {
  return state.notes.map((n) => n.accidental);
}

describe('analyzeNotes：无调号读谱规则', () => {
  it('同小节同音名同八度沿用最近写下的记号；没写过按本音读', () => {
    const state = makeState([
      { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
      { measure: 1, name: 'C', octave: 4, accidental: null, continuation: false },
      { measure: 1, name: 'E', octave: 4, accidental: null, continuation: false },
    ]);
    const analysis = analyzeNotes(state.notes);
    const cSharp = naturalMidi('C', 4) + 1;
    expect(pitches(state)).toEqual([cSharp, cSharp, naturalMidi('E', 4)]);
    expect(analysis.get(byIndex(state.notes, 1).id)!.source.kind).toBe('carried');
    expect(analysis.get(byIndex(state.notes, 2).id)!.source.kind).toBe('natural');
  });

  it('记号只在本小节内沿用，跨小节重新按本音读', () => {
    const state = makeState([
      { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
      { measure: 2, name: 'C', octave: 4, accidental: null, continuation: false },
    ]);
    expect(pitches(state)).toEqual([naturalMidi('C', 4) + 1, naturalMidi('C', 4)]);
  });

  it('不同八度互不沿用', () => {
    const state = makeState([
      { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
      { measure: 1, name: 'C', octave: 5, accidental: null, continuation: false },
    ]);
    expect(pitches(state)).toEqual([naturalMidi('C', 4) + 1, naturalMidi('C', 5)]);
  });

  it('延音接续音随起音读且自身无记号，且不污染小节沿用表', () => {
    const state = makeState([
      { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
      { measure: 1, name: 'C', octave: 4, accidental: null, continuation: true },
      { measure: 1, name: 'C', octave: 4, accidental: null, continuation: false },
    ]);
    const cSharp = naturalMidi('C', 4) + 1;
    expect(pitches(state)).toEqual([cSharp, cSharp, cSharp]);
    expect(state.notes[1].accidental).toBeNull();
    const analysis = analyzeNotes(state.notes);
    expect(analysis.get(state.notes[1].id)!.source.kind).toBe('tie');
    // 第三个音沿用的是第一个“写下”的升号，而非接续音。
    expect(analysis.get(state.notes[2].id)!.source).toMatchObject({ kind: 'carried', fromId: state.notes[0].id });
  });

  it('延音线可跨小节，整串随起音', () => {
    const state = makeState([
      { measure: 1, name: 'A', octave: 4, accidental: 'flat', continuation: false },
      { measure: 2, name: 'A', octave: 4, accidental: null, continuation: true },
      { measure: 3, name: 'A', octave: 4, accidental: null, continuation: true },
    ]);
    const aFlat = naturalMidi('A', 4) - 1;
    expect(pitches(state)).toEqual([aFlat, aFlat, aFlat]);
    const roots = buildTieChains(state.notes);
    expect(roots.get(state.notes[2].id)).toBe(state.notes[0].id);
  });

  it('接续音若与前一音不同名同八度则断链，按本音读', () => {
    const state = makeState([
      { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
      { measure: 1, name: 'D', octave: 4, accidental: null, continuation: true },
    ]);
    expect(pitches(state)).toEqual([naturalMidi('C', 4) + 1, naturalMidi('D', 4)]);
  });
});

describe('applyAccidentalEdit：改号、整串、补号', () => {
  it('点接续音改号时同一串延音一起改，接续音仍不写记号', () => {
    const state = makeState([
      { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
      { measure: 2, name: 'C', octave: 4, accidental: null, continuation: true },
      { measure: 3, name: 'C', octave: 4, accidental: null, continuation: true },
      { measure: 3, name: 'G', octave: 4, accidental: null, continuation: false },
    ]);
    // 点第 3 小节的接续音改为还原。
    const outcome = applyAccidentalEdit(state, state.notes[2].id, 'natural');
    expect(outcome.ok).toBe(true);
    expect(pitches(outcome.state).slice(0, 3)).toEqual([
      naturalMidi('C', 4),
      naturalMidi('C', 4),
      naturalMidi('C', 4),
    ]);
    expect(written(outcome.state).slice(0, 3)).toEqual(['natural', null, null]);
    // 串外音不受影响。
    expect(pitches(outcome.state)[3]).toBe(naturalMidi('G', 4));
  });

  it('串外音保留原音高：沿用音在记号变化后自动补号', () => {
    const state = makeState([
      { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
      { measure: 1, name: 'C', octave: 4, accidental: null, continuation: false },
    ]);
    const cSharp = naturalMidi('C', 4) + 1;
    const outcome = applyAccidentalEdit(state, state.notes[0].id, 'natural');
    expect(outcome.ok).toBe(true);
    expect(pitches(outcome.state)).toEqual([naturalMidi('C', 4), cSharp]);
    expect(written(outcome.state)).toEqual(['natural', 'sharp']);
    expect(outcome.adjusted).toEqual([state.notes[1].id]);
  });

  it('改为降号时串外沿用音补升号保音高；还原号用于抵消沿用', () => {
    const state = makeState([
      { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
      { measure: 1, name: 'C', octave: 4, accidental: null, continuation: false },
      { measure: 1, name: 'E', octave: 4, accidental: 'flat', continuation: false },
    ]);
    const before = pitches(state);
    const outcome = applyAccidentalEdit(state, state.notes[0].id, 'flat');
    expect(outcome.ok).toBe(true);
    // 起音降到 B3，第二个 C 仍是升 C4，E 降不变。
    expect(pitches(outcome.state)).toEqual([naturalMidi('C', 4) - 1, before[1], before[2]]);
    expect(written(outcome.state)).toEqual(['flat', 'sharp', 'flat']);
  });

  it('需要回到本音但小节有冲突沿用时补还原号', () => {
    const state = makeState([
      { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
      { measure: 1, name: 'C', octave: 4, accidental: null, continuation: false },
    ]);
    // 把第二个音（当前读作升 C）单独改为回本音：它不是延音串，自成一串。
    const outcome = applyAccidentalEdit(state, state.notes[1].id, 'natural');
    expect(outcome.ok).toBe(true);
    expect(pitches(outcome.state)).toEqual([naturalMidi('C', 4) + 1, naturalMidi('C', 4)]);
    expect(written(outcome.state)).toEqual(['sharp', 'natural']);
  });

  it('跨小节改音只动延音串，其他小节的同名音与记号原样保留', () => {
    const state = makeState([
      { measure: 1, name: 'A', octave: 4, accidental: 'flat', continuation: false },
      { measure: 2, name: 'A', octave: 4, accidental: null, continuation: true },
      { measure: 2, name: 'A', octave: 4, accidental: 'sharp', continuation: false },
      { measure: 2, name: 'D', octave: 5, accidental: null, continuation: false },
    ]);
    const dPitch = pitches(state)[3];
    const writtenSharpId = state.notes[2].id;
    const outcome = applyAccidentalEdit(state, state.notes[1].id, 'sharp');
    expect(outcome.ok).toBe(true);
    const aSharp = naturalMidi('A', 4) + 1;
    expect(pitches(outcome.state)).toEqual([aSharp, aSharp, aSharp, dPitch]);
    // 第 2 小节原本写下的升 A 记号保持不变。
    const kept = outcome.state.notes.find((n) => n.id === writtenSharpId)!;
    expect(kept.accidental).toBe('sharp');
  });

  it('清除记号回到本音；无冲突沿用时不留记号', () => {
    const state = makeState([
      { measure: 1, name: 'B', octave: 4, accidental: 'flat', continuation: false },
      { measure: 1, name: 'E', octave: 4, accidental: null, continuation: false },
    ]);
    const outcome = applyAccidentalEdit(state, state.notes[0].id, null);
    expect(outcome.ok).toBe(true);
    expect(pitches(outcome.state)[0]).toBe(naturalMidi('B', 4));
    expect(written(outcome.state)[0]).toBeNull();
  });

  it('重复施加相同记号时报告无变化且谱面不变', () => {
    const state = makeState([
      { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
    ]);
    const outcome = applyAccidentalEdit(state, state.notes[0].id, 'sharp');
    expect(outcome.ok).toBe(true);
    expect(outcome.changed).toEqual([]);
    expect(outcome.state.notes[0].accidental).toBe('sharp');
  });
});

describe('已校定保护', () => {
  it('改动会改变已校定串内音的音高时阻止并保留原谱', () => {
    const state = makeState([
      { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
      { measure: 2, name: 'C', octave: 4, accidental: null, continuation: true },
    ]);
    const verified = { [state.notes[1].id]: true };
    const withVerified = { ...state, verified };
    const outcome = applyAccidentalEdit(withVerified, state.notes[0].id, 'natural');
    expect(outcome.ok).toBe(false);
    expect(outcome.conflicts?.[0]).toMatchObject({ noteId: state.notes[1].id, reason: 'pitch' });
    expect(outcome.state).toBe(withVerified); // 原谱对象保留
    expect(pitches(outcome.state)).toEqual([naturalMidi('C', 4) + 1, naturalMidi('C', 4) + 1]);
  });

  it('补号会改动已校定音的记号时同样阻止', () => {
    const state = makeState([
      { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
      { measure: 1, name: 'C', octave: 4, accidental: null, continuation: false },
    ]);
    const verified = { [state.notes[1].id]: true };
    const withVerified = { ...state, verified };
    const outcome = applyAccidentalEdit(withVerified, state.notes[0].id, 'natural');
    expect(outcome.ok).toBe(false);
    expect(outcome.conflicts?.[0]).toMatchObject({ reason: 'accidental' });
    expect(outcome.state).toBe(withVerified);
    expect(written(outcome.state)).toEqual(['sharp', null]);
  });

  it('已校定音若音高与记号都不变（沿用即可）则不阻止', () => {
    const state = makeState([
      { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
      { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
    ]);
    const verified = { [state.notes[1].id]: true };
    const outcome = applyAccidentalEdit({ ...state, verified }, state.notes[0].id, 'flat');
    expect(outcome.ok).toBe(true);
    // 第二个音已写下升号，记号与音高均未变。
    expect(written(outcome.state)[1]).toBe('sharp');
    expect(pitches(outcome.state)[1]).toBe(naturalMidi('C', 4) + 1);
  });

  it('同小节补号场景：起音回本位，后续沿用音自动补号，已校定的后续音会阻止改动', () => {
    const state = makeState([
      { measure: 1, name: 'F', octave: 4, accidental: 'sharp', continuation: false },
      { measure: 1, name: 'F', octave: 4, accidental: null, continuation: false },
      { measure: 1, name: 'F', octave: 4, accidental: null, continuation: false },
    ]);
    const fSharp = naturalMidi('F', 4) + 1;
    // 未校定时：第二个音补升号，第三个音可沿用第二个音写下的升号（能不写就不写）。
    const free = applyAccidentalEdit(state, state.notes[0].id, 'natural');
    expect(free.ok).toBe(true);
    expect(written(free.state)).toEqual(['natural', 'sharp', null]);
    expect(pitches(free.state)).toEqual([naturalMidi('F', 4), fSharp, fSharp]);

    // 第二个音标校定后再做同样改动：补号会改其记号，整次阻止、原谱保留。
    const verified = { [state.notes[1].id]: true };
    const blocked = applyAccidentalEdit({ ...state, verified }, state.notes[0].id, 'natural');
    expect(blocked.ok).toBe(false);
    expect(blocked.conflicts?.map((c) => c.noteId)).toEqual([state.notes[1].id]);
    expect(written(blocked.state)).toEqual(['sharp', null, null]);
  });

  it('清除起音记号后，串外沿用音为保持原音高而补号', () => {
    const state = makeState([
      { measure: 1, name: 'B', octave: 3, accidental: 'flat', continuation: false },
      { measure: 1, name: 'B', octave: 3, accidental: null, continuation: false },
    ]);
    // 起音清除记号回本位；第二个音属串外，必须保持原音高（降 B），故补降号。
    const outcome = applyAccidentalEdit(state, state.notes[0].id, null);
    expect(pitches(outcome.state)).toEqual([naturalMidi('B', 3), naturalMidi('B', 3) - 1]);
    expect(written(outcome.state)).toEqual([null, 'flat']);
  });
});

describe('录入校验', () => {
  it('接续音必须与前一音同名同八度且不能带记号', () => {
    const base = makeState([
      { measure: 1, name: 'C', octave: 4, accidental: null, continuation: false },
    ]);
    expect(
      validateInput(
        { measure: 1, name: 'D', octave: 4, accidental: null, continuation: true },
        base.notes,
      ).valid,
    ).toBe(false);
    expect(
      validateInput(
        { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: true },
        base.notes,
      ).valid,
    ).toBe(false);
    expect(
      validateInput(
        { measure: 1, name: 'C', octave: 4, accidental: null, continuation: true },
        base.notes,
      ).valid,
    ).toBe(true);
  });

  it('appendNote 强制清除接续音记号', () => {
    let state = makeState([
      { measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
    ]);
    state = appendNote(state, {
      measure: 1,
      name: 'C',
      octave: 4,
      accidental: 'flat',
      continuation: true,
    });
    expect(state.notes[1].accidental).toBeNull();
  });
});
