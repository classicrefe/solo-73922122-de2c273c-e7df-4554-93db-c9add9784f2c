// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { mountApp } from '../src/app';

describe('校谱页界面冒烟测试', () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '<div id="app"></div>';
    mountApp(document.querySelector('#app')!);
  });

  function click(selector: string): void {
    const el = document.querySelector<HTMLButtonElement>(selector);
    expect(el).toBeTruthy();
    el!.click();
  }

  it('载入示例谱后渲染 7 个音，可选中并对延音串改号，再撤销退回', () => {
    click('#btn-sample');
    expect(document.querySelectorAll('.note-card').length).toBe(7);

    // 选中第一个音（m1 升 C 延音串的起音，该串含 m1 两个 C）。
    const firstCard = document.querySelector<HTMLButtonElement>('.note-card');
    firstCard!.click();
    expect(document.querySelector('.inspector')).toBeTruthy();
    expect(document.querySelectorAll('.note-card.in-chain').length).toBe(2);

    // 改为还原。
    click('[data-edit="natural"]');
    const banner = document.querySelector('.banner');
    expect(banner?.textContent).toContain('延音串已改为');
    // 起音写下还原号，接续音无记号。
    const cards = () => [...document.querySelectorAll<HTMLElement>('.note-card')];
    expect(cards()[0].querySelector('.written')?.textContent).toBe('♮');
    expect(cards()[1].querySelector('.written')).toBeNull();
    // m2 的 C 不受 m1 改动影响：无记号的本位 C 仍读作 C4，升 C 仍是升 C。
    expect(cards()[3].querySelector('.effective')?.textContent).toContain('C4');
    expect(cards()[4].querySelector('.written')?.textContent).toBe('♯');

    // 撤销后恢复升号。
    click('#btn-undo');
    expect(cards()[0].querySelector('.written')?.textContent).toBe('♯');
  });

  it('已校定音受保护时显示阻止横幅且谱面不变', () => {
    click('#btn-sample');
    const cards = () => [...document.querySelectorAll<HTMLElement>('.note-card')];
    // 选中第二张卡（升 C 的延音接续音）并校定。
    document.querySelectorAll<HTMLButtonElement>('.note-card')[1].click();
    click('[data-edit="verify"]');
    expect(document.querySelectorAll('.note-card.verified').length).toBe(1);

    // 改起音为还原，会改变该已校定接续音的音高，应被阻止。
    document.querySelectorAll<HTMLButtonElement>('.note-card')[0].click();
    click('[data-edit="natural"]');
    const banner = document.querySelector('.banner.error');
    expect(banner?.textContent).toContain('改动被阻止');
    expect(banner?.textContent).toContain('已校定');
    // 起音仍是升号。
    expect(cards()[0].querySelector('.written')?.textContent).toBe('♯');
  });

  it('可通过表单录入新音，非法接续被拦下', () => {
    const measure = document.querySelector<HTMLInputElement>('#f-measure')!;
    measure.value = '1';
    measure.dispatchEvent(new Event('change'));
    click('#btn-add');
    expect(document.querySelectorAll('.note-card').length).toBe(1);

    const cont = document.querySelector<HTMLInputElement>('#f-continuation')!;
    cont.checked = true;
    cont.dispatchEvent(new Event('change'));
    const name = document.querySelector<HTMLSelectElement>('#f-name')!;
    name.value = 'D';
    name.dispatchEvent(new Event('change'));
    click('#btn-add');
    const errors = document.querySelector('#form-errors');
    expect(errors?.textContent).toContain('同音名同八度');
    expect(document.querySelectorAll('.note-card').length).toBe(1);
  });

  it('端到端：跨小节延音改号 → 串外补号保音高 → 撤销退回原样', () => {
    // 自定义谱：m1 升C、跨小节接续C；m2 一个无号C（进入小节按本音读）。
    const score = {
      notes: [
        { id: 'a', measure: 1, name: 'C', octave: 4, accidental: 'sharp', continuation: false },
        { id: 'b', measure: 2, name: 'C', octave: 4, accidental: null, continuation: true },
        { id: 'c', measure: 2, name: 'C', octave: 4, accidental: null, continuation: false },
      ],
      verified: {},
    };
    localStorage.setItem('score-proofreader-v1', JSON.stringify(score));
    document.body.innerHTML = '<div id="app"></div>';
    mountApp(document.querySelector('#app')!);

    const cards = () => [...document.querySelectorAll<HTMLElement>('.note-card')];
    const effective = (i: number) => cards()[i].querySelector('.effective')!.textContent;
    const written = (i: number) => cards()[i].querySelector('.written')?.textContent ?? null;

    // 初始：a、b 读作升C；c 跨小节无沿用读作本位C。
    expect(effective(0)).toContain('C♯');
    expect(effective(1)).toContain('C♯');
    expect(effective(2)).toContain('C4');

    // 点跨小节接续音 b 改为还原，应整串（a、b）回本音。
    document.querySelectorAll<HTMLButtonElement>('.note-card')[1].click();
    expect(document.querySelectorAll('.note-card.in-chain').length).toBe(2);
    click('[data-edit="natural"]');
    expect(written(0)).toBe('♮'); // 起音补还原号
    expect(written(1)).toBeNull(); // 接续音不落号
    expect(effective(0)).toContain('C4');
    expect(effective(1)).toContain('C4');
    // 串外的 c 不受影响。
    expect(effective(2)).toContain('C4');
    expect(written(2)).toBeNull();

    // 再做一次会触发串外补号的改号：把起音改回升，随后把 c 改成升 C，
    // 再让起音回还原 —— 此时 c 已明确写下升号，音高与记号都保持不变。
    document.querySelectorAll<HTMLButtonElement>('.note-card')[0].click();
    click('[data-edit="sharp"]');
    document.querySelectorAll<HTMLButtonElement>('.note-card')[2].click();
    click('[data-edit="sharp"]');
    expect(written(2)).toBe('♯');
    document.querySelectorAll<HTMLButtonElement>('.note-card')[0].click();
    click('[data-edit="natural"]');
    expect(effective(0)).toContain('C4');
    expect(effective(2)).toContain('C♯'); // 串外音音高保留
    expect(written(2)).toBe('♯'); // 记号也保留，无需补号

    // 连续撤销全部 4 次编辑，退回最初状态。
    click('#btn-undo');
    click('#btn-undo');
    click('#btn-undo');
    click('#btn-undo');
    expect(written(0)).toBe('♯');
    expect(written(1)).toBeNull();
    expect(effective(0)).toContain('C♯');
    expect(effective(2)).toContain('C4');
  });
});
