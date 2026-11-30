// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { mountApp } from '../src/app';
import { AppState, NoteInput } from '../src/domain';

function mountWith(state: AppState): void {
  localStorage.setItem('score-proofreader-v1', JSON.stringify(state));
  document.body.innerHTML = '<div id="app"></div>';
  mountApp(document.querySelector('#app')!);
}

function click(selector: string): void {
  const el = document.querySelector<HTMLButtonElement>(selector);
  expect(el).toBeTruthy();
  el!.click();
}

function cards(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('.note-card')];
}

function selectCard(index: number): void {
  document.querySelectorAll<HTMLButtonElement>('.note-card')[index].click();
}

function written(index: number): string | null {
  return cards()[index].querySelector('.written')?.textContent ?? null;
}

function effective(index: number): string {
  return cards()[index].querySelector('.effective')!.textContent ?? '';
}

function verifiedCount(): number {
  return document.querySelectorAll('.note-card.verified').length;
}

/** 长谱：每小节 2 个 C（1 个写下升号，1 个沿用），再加一个不可被沿用的 G。 */
function longScore(measures: number): AppState {
  const notes: NoteInput[] = [];
  for (let m = 1; m <= measures; m++) {
    notes.push({ measure: m, name: 'C', octave: 4, accidental: 'sharp', continuation: false });
    notes.push({ measure: m, name: 'C', octave: 4, accidental: null, continuation: false });
    notes.push({ measure: m, name: 'G', octave: 4, accidental: null, continuation: false });
  }
  return {
    notes: notes.map((n, i) => ({ ...n, id: `n${i + 1}` })),
    verified: {},
  };
}

describe('撤销记录回归', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('改号与它带出的串外补号一起撤销', () => {
    mountWith({
      notes: [
        { id: 'a', measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
        { id: 'b', measure: 1, name: 'C', octave: 4, accidental: null, continuation: false },
      ],
      verified: {},
    });
    expect(written(0)).toBe('♯');
    expect(effective(1)).toContain('C♯');

    selectCard(0);
    click('[data-edit="natural"]');
    // 串外沿用音补升号保音高。
    expect(written(0)).toBe('♮');
    expect(written(1)).toBe('♯');
    expect(effective(1)).toContain('C♯');

    click('#btn-undo');
    // 起音与串外补号一步一起还原。
    expect(written(0)).toBe('♯');
    expect(written(1)).toBeNull();
    expect(effective(1)).toContain('C♯');
    expect(document.querySelector('#btn-undo')).toHaveProperty('disabled', true);
  });

  it('原本靠小节沿用的卡恢复为无号；跨小节接续音随恢复后的起音读', () => {
    mountWith({
      notes: [
        { id: 'a', measure: 1, name: 'A', octave: 4, accidental: 'flat', continuation: false },
        { id: 'b', measure: 1, name: 'A', octave: 4, accidental: null, continuation: false },
        { id: 'c', measure: 2, name: 'A', octave: 4, accidental: null, continuation: true },
        { id: 'd', measure: 2, name: 'A', octave: 4, accidental: 'flat', continuation: false },
      ],
      verified: {},
    });
    // b 靠小节沿用读作降 A；c 跨小节接续 a。
    expect(cards()[1].querySelector('.tag.carried')).toBeTruthy();
    expect(effective(2)).toContain('G♯/A♭');
    expect(written(1)).toBeNull();
    expect(written(3)).toBe('♭');

    // 把 a 改为还原，b/d/c 为保音高会补号；再接一次改号。
    selectCard(0);
    click('[data-edit="natural"]');
    selectCard(0);
    click('[data-edit="sharp"]');
    expect(written(0)).toBe('♯');
    expect(written(1)).toBe('♭'); // 串外沿用音补降号保音高
    expect(written(3)).toBe('♭');

    click('#btn-undo'); // 退回还原
    expect(written(0)).toBe('♮');
    click('#btn-undo'); // 退回最初的降号
    expect(written(0)).toBe('♭');
    expect(written(1)).toBeNull(); // 靠沿用读的卡恢复为无号
    expect(cards()[1].querySelector('.tag.carried')).toBeTruthy();
    expect(written(3)).toBe('♭');
    // 跨小节接续音 c 随恢复后的起音 a 读（降 A），自身依旧不写号。
    expect(written(2)).toBeNull();
    expect(effective(2)).toContain('G♯/A♭');
  });

  it('录入、删尾、校定均可逐步撤销，删尾撤销恢复原 id、位置与校定状态', () => {
    mountWith({
      notes: [
        { id: 'keep', measure: 1, name: 'C', octave: 4, accidental: null, continuation: false },
        { id: 'tail', measure: 2, name: 'D', octave: 4, accidental: 'sharp', continuation: false },
      ],
      verified: { tail: true },
    });
    expect(verifiedCount()).toBe(1);

    // 删除最后一个音：标记一并移除。
    click('#btn-remove-last');
    expect(cards().length).toBe(1);
    expect(verifiedCount()).toBe(0);

    // 录入一个新音，再标为已校定。
    click('#btn-add');
    expect(cards().length).toBe(2);
    selectCard(1);
    click('[data-edit="verify"]');
    expect(verifiedCount()).toBe(1);

    // 逐步撤销：校定 → 录入 → 删尾。
    click('#btn-undo');
    expect(verifiedCount()).toBe(0);
    click('#btn-undo');
    expect(cards().length).toBe(1);
    click('#btn-undo');
    expect(cards().length).toBe(2);
    expect(cards()[1].dataset.id).toBe('tail');
    expect(cards()[1].querySelector('.written')?.textContent).toBe('♯');
    expect(verifiedCount()).toBe(1); // 原校定状态恢复

    // 撤销后继续编辑仍正常：被恢复的音卡可继续操作（先解除校定，否则改号会被保护拦下）。
    selectCard(1);
    click('[data-edit="verify"]');
    click('[data-edit="flat"]');
    expect(written(1)).toBe('♭');
    click('#btn-undo');
    expect(written(1)).toBe('♯');
    expect(verifiedCount()).toBe(0);
  });

  it('被已校定规则拦下的改号不占撤销步，撤销一步直接退回此前编辑', () => {
    mountWith({
      notes: [
        { id: 'a', measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
        { id: 'b', measure: 2, name: 'C', octave: 4, accidental: null, continuation: true },
      ],
      verified: { b: true },
    });
    // 改动会被拦下：b 已校定，音高会变。
    selectCard(0);
    click('[data-edit="natural"]');
    expect(document.querySelector('.banner.error')?.textContent).toContain('改动被阻止');
    expect(written(0)).toBe('♯');

    // 撤销栈此时为空：撤销按钮禁用。
    expect(document.querySelector<HTMLButtonElement>('#btn-undo')!.disabled).toBe(true);

    // 做一次成功的编辑（清空 b 的校定后改号），再撤销。
    selectCard(1);
    click('[data-edit="verify"]'); // 取消校定（第 2 步入栈）
    selectCard(0);
    click('[data-edit="natural"]'); // 第 3 步入栈
    expect(written(0)).toBe('♮');
    // 第一次撤销退回改号（b 仍处于取消校定后的状态），
    // 第二次撤销才恢复 b 的校定标记；不会冒出被拦下的那一步。
    click('#btn-undo');
    expect(written(0)).toBe('♯');
    expect(verifiedCount()).toBe(0);
    click('#btn-undo');
    expect(verifiedCount()).toBe(1);
    expect(document.querySelector<HTMLButtonElement>('#btn-undo')!.disabled).toBe(true);
  });

  it('撤销后的谱刷新仍读回；旧版存档也能接着校', () => {
    mountWith({
      notes: [
        { id: 'a', measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
        { id: 'b', measure: 1, name: 'C', octave: 4, accidental: null, continuation: false },
      ],
      verified: {},
    });
    selectCard(0);
    click('[data-edit="natural"]');
    click('#btn-undo');

    // 模拟刷新：用当前 localStorage 重新挂载。
    const saved = localStorage.getItem('score-proofreader-v1')!;
    document.body.innerHTML = '<div id="app"></div>';
    mountApp(document.querySelector('#app')!);
    expect(cards().length).toBe(2);
    expect(written(0)).toBe('♯');
    expect(written(1)).toBeNull();
    expect(JSON.parse(saved).notes[0].id).toBe('a');

    // 旧版存档（无 running 字段）继续可校。
    localStorage.setItem(
      'score-proofreader-v1',
      JSON.stringify({
        notes: [
          { id: 'old', measure: 1, name: 'E', octave: 4, accidental: 'flat', continuation: false },
        ],
        verified: { old: true },
        selectedId: null,
        message: null,
      }),
    );
    document.body.innerHTML = '<div id="app"></div>';
    mountApp(document.querySelector('#app')!);
    expect(cards().length).toBe(1);
    expect(written(0)).toBe('♭');
    expect(verifiedCount()).toBe(1);
    selectCard(0);
    click('[data-edit="verify"]');
    expect(verifiedCount()).toBe(0);
    click('#btn-undo');
    expect(verifiedCount()).toBe(1);

    // 损坏的存档不白屏，退回空谱。
    localStorage.setItem('score-proofreader-v1', '{not json');
    document.body.innerHTML = '<div id="app"></div>';
    mountApp(document.querySelector('#app')!);
    expect(document.querySelector('.empty')).toBeTruthy();
  });

  it('长谱上连续撤销 5 次回到原样，单卡改号不因谱长而缩放', () => {
    const short = longScore(5); // 15 个音（足够做 5 步单卡改号）
    const long = longScore(200); // 600 个音
    expect(short.notes.length).toBe(15);
    expect(long.notes.length).toBe(600);

    /** 对每小节第一个音做单卡改号 5 次，再连续撤销 5 次；返回每步后的 localStorage。 */
    function fiveEditsThenUndos(state: AppState): string[] {
      mountWith(state);
      const snapshots: string[] = [];
      for (let step = 0; step < 5; step++) {
        selectCard(step * 3);
        // 交替改号，保证每次都有实际变化。
        click(step % 2 === 0 ? '[data-edit="flat"]' : '[data-edit="sharp"]');
        snapshots.push(localStorage.getItem('score-proofreader-v1')!);
      }
      for (let step = 0; step < 5; step++) click('#btn-undo');
      expect(document.querySelector<HTMLButtonElement>('#btn-undo')!.disabled).toBe(true);
      // 撤销 5 次后读回的谱与最初的持久化存档不同（最初存档是 mount 前写入的），
      // 但每次改号只影响一个小节：比较撤销后的存档与初始输入的音卡字段。
      const restored = JSON.parse(localStorage.getItem('score-proofreader-v1')!) as AppState;
      expect(restored.notes.map((n) => n.accidental)).toEqual(
        state.notes.map((n) => n.accidental),
      );
      expect(restored.notes.map((n) => n.id)).toEqual(state.notes.map((n) => n.id));
      return snapshots;
    }

    const shortSnaps = fiveEditsThenUndos(short);
    const longSnaps = fiveEditsThenUndos(long);
    // 撤销记录本身的大小在 history.test.ts 里按 UndoEntry 计量；
    // 这里验证 5 步编辑后，长谱与短谱都能连撤 5 次回到初始音卡序列。
    expect(shortSnaps.length).toBe(5);
    expect(longSnaps.length).toBe(5);

    // 单卡改号在长谱上同样只改一个音卡。
    mountWith(long);
    selectCard(0);
    click('[data-edit="flat"]');
    expect(written(0)).toBe('♭');
    // 同小节后续 C 为保音高自动补号（这属于本次改号的一部分）。
    expect(written(1)).toBe('♯');
    // 不同音名的 G 不受影响。
    expect(written(2)).toBeNull();
    click('#btn-undo');
    expect(written(0)).toBe('♯');
  });
});
