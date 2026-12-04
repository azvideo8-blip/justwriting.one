// MV-1: ответ, который ещё пишется, проявляется словами. Проход режет текстовые
// узлы на <span class="w">; словам, которых не было в прошлом показанном куске
// (номер ≥ shown), даёт ещё «w-in» и задержку каскада. Стоит ПОСЛЕ санитайзера и
// создаёт только span с фиксированным классом и задержкой — чужого HTML не вносит.

interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/** Сколько слов показано (после коммита) и сколько насчитал последний проход. */
export interface WordTrack {
  shown: number;
  total: number;
}

const STEP_MS = 45;
// Каскад не длиннее 300 мс: текст не должен отставать от потока.
const CASCADE_MAX_MS = 300;

// Код не режем (пробелы и переносы в нём значимы), чип цитаты — цельная плашка.
function isOpaque(node: HastNode): boolean {
  if (node.tagName === 'code' || node.tagName === 'pre') return true;
  const href = node.properties?.href;
  return node.tagName === 'a' && typeof href === 'string' && href.startsWith('#cite-');
}

export function rehypeWordSpans(track: { current: WordTrack }) {
  return (tree: HastNode): void => {
    // react-markdown пересобирает дерево на каждом куске, а закрывшаяся разметка
    // перемонтирует поддерево. Счётчик показанных слов не даёт старым словам
    // получить «w-in» заново — иначе они мигнули бы.
    const shown = track.current.shown;
    let n = 0;
    const walk = (node: HastNode) => {
      if (!node.children) return;
      const out: HastNode[] = [];
      for (const child of node.children) {
        if (child.type !== 'text' || !child.value) {
          if (child.type === 'element' && !isOpaque(child)) walk(child);
          out.push(child);
          continue;
        }
        for (const part of child.value.split(/(\s+)/)) {
          if (!part) continue;
          if (/^\s/.test(part)) {
            out.push({ type: 'text', value: part });
            continue;
          }
          const properties = n >= shown
            ? { className: ['w', 'w-in'], style: `transition-delay:${Math.min((n - shown) * STEP_MS, CASCADE_MAX_MS)}ms` }
            : { className: ['w'] };
          out.push({ type: 'element', tagName: 'span', properties, children: [{ type: 'text', value: part }] });
          n++;
        }
      }
      node.children = out;
    };
    walk(tree);
    track.current.total = n;
  };
}
