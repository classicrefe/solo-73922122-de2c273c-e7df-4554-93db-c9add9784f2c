// 交付前实测：补号后连续撤销；同次数单卡改号下，长谱 vs 短谱的撤销记录量。
//
// 运行：npx tsx scripts/measure-undo.ts
// 注意：脚本通过 src 的纯函数与无 DOM 的 controller 驱动，与页面共用同一套撤销逻辑。
import { AppState, NoteInput, replaceScore } from '../src/domain';
import { createController } from '../src/app';
import { UndoEntry, undoLogBytes } from '../src/history';

/** 每小节 3 个音：写下升号的 C、靠小节沿用读升 C 的无号 C、G。 */
function longScore(measures: number): AppState {
  const inputs: NoteInput[] = [];
  for (let m = 1; m <= measures; m++) {
    inputs.push({ measure: m, name: 'C', octave: 4, accidental: 'sharp', continuation: false });
    inputs.push({ measure: m, name: 'C', octave: 4, accidental: null, continuation: false });
    inputs.push({ measure: m, name: 'G', octave: 4, accidental: null, continuation: false });
  }
  return replaceScore(inputs);
}

// 交替改号：起音原为升号，改降/还原都是实际变化。
const options: Array<'flat' | 'natural'> = ['flat', 'natural'];
const steps = 10;

function sameScore(a: AppState, b: AppState): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 每步改一个小节起音（改号 + 带出的串外补号），随后连续撤销。 */
function run(state: AppState) {
  const c = createController(state);
  const labels: string[] = [];
  for (let i = 0; i < steps; i++) {
    const target = c.getState().notes[i * 3];
    const accidental = options[i % options.length];
    const before = c.getHistorySize();
    c.editAccidental(target.id, accidental);
    if (c.getHistorySize() > before) {
      labels.push(`m${target.measure} 起音改 ${accidental}`);
    }
  }
  const entries = c.getHistory().slice() as UndoEntry[];
  const trail: string[] = [];
  for (let i = entries.length - 1; i >= 0; i--) {
    c.undo();
    trail.push(
      `撤销「${labels[i]}」→ ${c
        .getState()
        .notes.slice(0, 3)
        .map((n) => `${n.name}${n.accidental ?? '-'}`)
        .join(' ')} …`,
    );
  }
  return { entries, restored: c.getState(), trail };
}

/** 旧实现的做法：每次编辑把整份谱面压入撤销栈，便于对照。 */
function snapshotStyleBytes(state: AppState): number {
  const c = createController(state);
  // 旧实现每做一步（含无变化的一步）都把整份谱面压栈。
  const snapshots: AppState[] = [state];
  for (let i = 0; i < steps; i++) {
    c.editAccidental(c.getState().notes[i * 3].id, options[i % options.length]);
    snapshots.push(c.getState());
  }
  return new TextEncoder().encode(JSON.stringify(snapshots)).length;
}

const short = longScore(10); // 30 音
const long = longScore(300); // 900 音
const shortRun = run(short);
const longRun = run(long);

const shortBytes = undoLogBytes(shortRun.entries);
const longBytes = undoLogBytes(longRun.entries);
const shortSnap = snapshotStyleBytes(short);
const longSnap = snapshotStyleBytes(long);

console.log('== 补号后连续撤销 ==');
console.log('短谱(30 音) 连撤 10 步后与初始完全一致:', sameScore(short, shortRun.restored));
console.log('长谱(900 音) 连撤 10 步后与初始完全一致:', sameScore(long, longRun.restored));
console.log('长谱撤销轨迹（每步后 m1 前三个音）：');
for (const t of longRun.trail) console.log('  ', t);

console.log('\n== 同样 10 次单卡改号：撤销记录量 ==');
console.log(`短谱 entries=${shortRun.entries.length} bytes=${shortBytes} 平均/步=${(shortBytes / steps).toFixed(1)}`);
console.log(`长谱 entries=${longRun.entries.length} bytes=${longBytes} 平均/步=${(longBytes / steps).toFixed(1)}`);
console.log('长/短 比值:', (longBytes / shortBytes).toFixed(2));

console.log('\n== 旧快照式对照（同一操作序列）==');
console.log(`短谱快照=${shortSnap} 长谱快照=${longSnap} 长/短=${(longSnap / shortSnap).toFixed(2)}`);
console.log('长谱下新记录相对旧快照节省:', (longSnap / longBytes).toFixed(1), 'x');
console.log('\n单条改号记录示例:', JSON.stringify(longRun.entries[0]));

console.log('\n== 录入 / 删尾 / 校定 的撤销记录 ==');
{
  const c = createController(short);
  c.addNote({ measure: 11, name: 'E', octave: 4, accidental: 'flat', continuation: false });
  console.log('录入 entry:', JSON.stringify(c.getHistory()[0]));

  const added = c.getState().notes[c.getState().notes.length - 1];
  c.toggleVerified(added.id);
  console.log('校定 entry:', JSON.stringify(c.getHistory()[1]));

  c.removeLast();
  const removeEntry = c.getHistory()[2];
  console.log('删尾 entry:', JSON.stringify(removeEntry));

  c.undo();
  const restored = c.getState().notes[c.getState().notes.length - 1];
  console.log(
    '撤销删尾：恢复原 id =',
    restored.id === added.id,
    `(${restored.id})`,
    '| 位置 = 末位',
    '| 校定 =',
    !!c.getState().verified[restored.id],
  );
  c.undo();
  c.undo();
  console.log(
    '再撤销两步：音数 =',
    c.getState().notes.length,
    '| 末尾 =',
    c.getState().notes[c.getState().notes.length - 1].id,
    '| 撤销栈 =',
    c.getHistorySize(),
  );
}

console.log('\n== 被校定规则拦下的改号 ==');
{
  const c = createController(longScore(2));
  c.toggleVerified(c.getState().notes[1].id);
  const before = c.getHistorySize();
  const outcome = c.editAccidental(c.getState().notes[0].id, 'natural');
  console.log(
    '被拦下 =',
    !outcome.ok,
    '| 撤销栈长度不变 =',
    c.getHistorySize() === before,
    `(${before})`,
  );
  c.undo();
  console.log(
    '撤销一步退回校定前（校定标记 =',
    !!c.getState().verified[c.getState().notes[1].id],
    '），未重放被拦下的改号，起音记号 =',
    c.getState().notes[0].accidental,
  );
}

console.log('\n== 撤销后的谱存档 ==');
{
  const initial = longScore(3);
  let saved: AppState | null = null;
  const c = createController(initial, {
    persist: (s) => {
      saved = s;
    },
  });
  c.editAccidental(c.getState().notes[0].id, 'natural');
  c.undo();
  console.log(
    '撤销后交给 localStorage 的谱与初始完全一致:',
    saved !== null && sameScore(saved, initial),
  );
}
